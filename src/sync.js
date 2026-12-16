import { loadConfig } from './config.js';
import { parseListingPage, isBlockPage } from './parse.js';
import { parseRobots, isAllowed } from './robots.js';
import { raiseAlert } from './alerts.js';

// ------------------------------------------------------------------ state kv
export async function getState(db) {
  const { results } = await db.prepare('SELECT k, v FROM sync_state').all();
  const s = {};
  for (const r of results || []) s[r.k] = r.v;
  return s;
}
async function setState(db, obj) {
  const stmts = Object.entries(obj).map(([k, v]) =>
    db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v == null ? null : String(v))
  );
  if (stmts.length) await db.batch(stmts);
}

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chunk = (arr, n) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

// -------------------------------------------------------------- one request
async function fetchPage(url, cfg, validators, statuses, { fetchImpl, sleep }) {
  const delays = cfg.source.retryDelaysMs;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    const headers = {
      'User-Agent': cfg.source.userAgent,
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    };
    if (validators?.last_modified) headers['If-Modified-Since'] = validators.last_modified;
    if (validators?.etag) headers['If-None-Match'] = validators.etag;

    let res, body = '', code;
    try {
      res = await fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(cfg.source.fetchTimeoutMs) });
      code = res.status;
      body = code === 304 ? '' : await res.text();
    } catch (e) {
      code = 'network';
    }
    statuses[code] = (statuses[code] || 0) + 1;

    if (code === 200 && !isBlockPage(200, body)) {
      return { ok: true, status: 200, body, lastModified: res.headers.get('last-modified'), etag: res.headers.get('etag') };
    }
    if (code === 304) return { ok: true, status: 304 };
    // A block (403 or a challenge page) is the site saying no. Stop; don't hammer it.
    if (code === 403 || (code === 200 && isBlockPage(200, body))) return { ok: false, blocked: true, status: code, body };
    if (code === 404 || code === 410) return { ok: false, status: code, body, notFound: true };
    const retryable = code === 'network' || code === 429 || (typeof code === 'number' && code >= 500);
    if (!retryable || attempt === delays.length) return { ok: false, status: code, body };
    let wait = delays[attempt];
    const ra = res?.headers?.get?.('retry-after');
    if (ra && /^\d+$/.test(ra)) wait = Math.max(wait, Math.min(+ra * 1000, 120000));
    await sleep(wait);
  }
  return { ok: false, status: 'exhausted' };
}

// ---------------------------------------------------------------- the cycle
// opts: { trigger: 'cron'|'manual', force, fetchImpl, sleep, now }
export async function runSync(env, opts = {}) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const fetchImpl = opts.fetchImpl || fetch;
  const sleep = opts.sleep || realSleep;
  const now = () => (opts.now ? opts.now() : new Date());
  const trigger = opts.trigger || 'cron';

  if (!cfg.source.enabled) return { skipped: 'SYNC_ENABLED is false' };
  if (!cfg.source.baseUrl) return { skipped: 'SOURCE_BASE_URL is not set' };

  const state = await getState(db);
  const t0 = now();
  const cadence = +(state.cadence_minutes || cfg.cadence.normalMinutes);
  if (!opts.force) {
    if (state.blocked_until && t0 < new Date(state.blocked_until)) return { skipped: 'cooling down after a block until ' + state.blocked_until };
    // Cron fires every 30 minutes; after repeated failures only every other tick runs.
    if (state.last_attempt_at && t0 - new Date(state.last_attempt_at) < (cadence - 5) * 60000) return { skipped: `cadence is ${cadence} min` };
  }

  const startedAt = t0.toISOString();
  const runIns = await db.prepare('INSERT INTO runs (started_at, trigger, status) VALUES (?, ?, ?)').bind(startedAt, trigger, 'running').run();
  const runId = runIns.meta.last_row_id;
  const statuses = {};
  const log = [];
  const alerts = [];
  const alert = async (kind, message) => alerts.push(await raiseAlert(db, cfg, { runId, kind, message }, fetchImpl));

  const saveRaw = async (page, url, http, reason, html) => {
    await db
      .prepare('INSERT INTO raw_pages (run_id, page, url, http, reason, html, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(runId, page, url, typeof http === 'number' ? http : null, reason, (html || '').slice(0, 900000), now().toISOString())
      .run();
  };

  let pagesOk = 0, pagesNotModified = 0, pagesFailed = 0;
  let failure = null; // 'blocked' | 'robots' | 'http' | 'parse' | 'zero_rows'
  const rows = [];
  const touchedVins = [];

  // ---- robots.txt (one request per cycle)
  const base = cfg.source.baseUrl;
  const firstPath = `${cfg.source.listPath}?${cfg.source.pageParam}=1`;
  try {
    const r = await fetchImpl(base + '/robots.txt', { headers: { 'User-Agent': cfg.source.userAgent }, signal: AbortSignal.timeout(cfg.source.fetchTimeoutMs) });
    statuses['robots:' + r.status] = (statuses['robots:' + r.status] || 0) + 1;
    const body = await r.text();
    if (r.status === 403 || isBlockPage(r.status, body)) {
      failure = 'blocked';
      log.push('robots.txt request was blocked (' + r.status + ')');
      await saveRaw(0, base + '/robots.txt', r.status, 'blocked', body.slice(0, 20000));
    } else if (r.ok && !isAllowed(parseRobots(body), cfg.source.userAgent, firstPath)) {
      failure = 'robots';
      log.push('robots.txt disallows ' + firstPath + ' for this crawler');
    }
  } catch (e) {
    statuses['robots:network'] = (statuses['robots:network'] || 0) + 1;
    log.push('robots.txt unreachable; continuing with the listing pages');
  }

  // ---- listing pages, strictly one at a time
  if (!failure) {
    const { results: cacheRows } = await db.prepare('SELECT * FROM page_cache').all();
    const cache = new Map((cacheRows || []).map((r) => [r.page, r]));
    let prevSig = null;
    let lastPageHint = null;
    let reachedEnd = false;

    for (let p = 1; p <= cfg.source.maxPages; p++) {
      if (p > 1) await sleep(cfg.source.pageDelayMs);
      const url = `${base}${cfg.source.listPath}?${cfg.source.pageParam}=${p}`;
      const res = await fetchPage(url, cfg, cache.get(p), statuses, { fetchImpl, sleep });

      if (!res.ok) {
        if (res.notFound && p > 1) { reachedEnd = true; break; }
        pagesFailed++;
        if (res.blocked) {
          failure = 'blocked';
          log.push(`page ${p}: blocked (${res.status})`);
          await saveRaw(p, url, res.status, 'blocked', (res.body || '').slice(0, 20000));
        } else {
          failure = 'http';
          log.push(`page ${p}: gave up after retries (${res.status})`);
        }
        break;
      }

      let vins;
      if (res.status === 304) {
        const c = cache.get(p);
        vins = c?.vins ? JSON.parse(c.vins) : null;
        if (!vins) { pagesFailed++; failure = 'http'; log.push(`page ${p}: 304 without a cached copy`); break; }
        pagesNotModified++;
        touchedVins.push(...vins);
      } else {
        const parsed = parseListingPage(res.body, { pageUrl: url, pageParam: cfg.source.pageParam, excludedLocations: cfg.excludedLocations });
        if (parsed.lastPage) lastPageHint = Math.max(lastPageHint || 0, parsed.lastPage);
        vins = parsed.vehicles.map((v) => v.vin);
        if (!vins.length) {
          const expectedMore = p === 1 || (lastPageHint && p <= lastPageHint);
          if (expectedMore) {
            pagesFailed++;
            failure = p === 1 ? 'zero_rows' : 'parse';
            log.push(`page ${p}: had content but no vehicles could be read — saved raw HTML`);
            await saveRaw(p, url, 200, 'no vehicles parsed', res.body);
            break;
          }
          reachedEnd = true;
          break;
        }
        rows.push(...parsed.vehicles);
        pagesOk++;
        await db
          .prepare('INSERT INTO page_cache (page, last_modified, etag, vins, fetched_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(page) DO UPDATE SET last_modified = excluded.last_modified, etag = excluded.etag, vins = excluded.vins, fetched_at = excluded.fetched_at')
          .bind(p, res.lastModified || null, res.etag || null, JSON.stringify(vins), now().toISOString())
          .run();
      }

      const sig = [...vins].sort().join(',');
      if (sig === prevSig) {
        // The site serves its last page again for out-of-range numbers: we're past the end.
        if (res.status === 200) { pagesOk--; rows.splice(rows.length - vins.length, vins.length); }
        else { pagesNotModified--; touchedVins.splice(touchedVins.length - vins.length, vins.length); }
        reachedEnd = true;
        break;
      }
      prevSig = sig;
      if (lastPageHint && p >= lastPageHint) { reachedEnd = true; break; }
    }
    if (!failure && !reachedEnd) log.push(`stopped at SOURCE_MAX_PAGES (${cfg.source.maxPages}); raise it if the lot has grown`);
  }

  // ---- apply
  const nowIso = now().toISOString();
  const seen = new Map();
  for (const v of rows) if (!seen.has(v.vin)) seen.set(v.vin, v);
  const excl = cfg.excludedLocations.map((s) => s.toLowerCase());
  const isExcluded = (v) => v.location && excl.some((e) => v.location.toLowerCase().includes(e));
  const kept = [...seen.values()].filter((v) => !isExcluded(v));
  const rowsExcluded = seen.size - kept.length;

  let added = 0, removed = 0, status, message;
  const consecutiveBefore = +(state.consecutive_failures || 0);

  if (!failure) {
    const { results: activeRows } = await db.prepare('SELECT vin FROM vehicles WHERE active = 1').all();
    const activeSet = new Set((activeRows || []).map((r) => r.vin));
    const touchedExisting = [...new Set(touchedVins)].filter((v) => !seen.has(v));
    const presentCount = kept.length + touchedExisting.filter((v) => activeSet.has(v)).length;

    if (presentCount === 0) {
      failure = 'zero_rows';
    } else {
      // upsert
      const up = `INSERT INTO vehicles (vin, stock, year, make, model, trim, drivetrain, ext_color, int_color, mileage, price_text, price_cents, status, location, detail_url, photo_url, condition, first_seen, last_seen, active, removed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL)
        ON CONFLICT(vin) DO UPDATE SET
          stock = COALESCE(excluded.stock, vehicles.stock), year = COALESCE(excluded.year, vehicles.year),
          make = COALESCE(excluded.make, vehicles.make), model = COALESCE(excluded.model, vehicles.model),
          trim = COALESCE(excluded.trim, vehicles.trim), drivetrain = COALESCE(excluded.drivetrain, vehicles.drivetrain),
          ext_color = COALESCE(excluded.ext_color, vehicles.ext_color), int_color = COALESCE(excluded.int_color, vehicles.int_color),
          mileage = excluded.mileage, price_text = COALESCE(excluded.price_text, vehicles.price_text), price_cents = excluded.price_cents,
          status = COALESCE(excluded.status, vehicles.status), location = COALESCE(excluded.location, vehicles.location),
          detail_url = COALESCE(excluded.detail_url, vehicles.detail_url), photo_url = COALESCE(excluded.photo_url, vehicles.photo_url),
          condition = excluded.condition, last_seen = excluded.last_seen, active = 1, removed_at = NULL`;
      for (const part of chunk(kept, 50)) {
        await db.batch(part.map((v) =>
          db.prepare(up).bind(v.vin, v.stock ?? null, v.year ?? null, v.make ?? null, v.model ?? null, v.trim ?? null, v.drivetrain ?? null, v.ext_color ?? null, v.int_color ?? null, v.mileage ?? null, v.price_text ?? null, v.price_cents ?? null, v.status ?? null, v.location ?? null, v.detail_url ?? null, v.photo_url ?? null, v.condition, nowIso, nowIso)
        ));
      }
      added = kept.filter((v) => !activeSet.has(v.vin)).length;
      for (const part of chunk(touchedExisting, 90)) {
        await db.prepare(`UPDATE vehicles SET last_seen = ? WHERE vin IN (${part.map(() => '?').join(',')})`).bind(nowIso, ...part).run();
      }

      // If the exclusion list changed, units already stored for an excluded location go now.
      if (excl.length) {
        const { results: locRows } = await db.prepare('SELECT vin, location FROM vehicles WHERE active = 1 AND location IS NOT NULL').all();
        const purge = (locRows || []).filter(isExcluded).map((r) => r.vin);
        for (const part of chunk(purge, 90)) {
          await db.prepare(`DELETE FROM vehicles WHERE vin IN (${part.map(() => '?').join(',')})`).bind(...part).run();
        }
      }

      const prevGood = +(state.last_good_count || 0);
      const dropped = prevGood > 0 && presentCount < prevGood * (1 - cfg.dropAlertFraction);
      if (dropped) {
        status = 'ok_removals_held';
        message = `Parsed ${presentCount} units vs ${prevGood} last time (more than ${Math.round(cfg.dropAlertFraction * 100)}% fewer). Removals were held this cycle in case the parser broke.`;
        await alert('row_count_drop', message);
      } else {
        const del = await db.prepare('UPDATE vehicles SET active = 0, removed_at = ? WHERE active = 1 AND last_seen < ?').bind(nowIso, startedAt).run();
        removed = del.meta?.changes ?? 0;
        status = 'ok';
      }
      const cutoff = new Date(now() - cfg.hardDeleteAfterHours * 3600000).toISOString();
      await db.prepare('DELETE FROM vehicles WHERE active = 0 AND removed_at < ?').bind(cutoff).run();

      await setState(db, {
        consecutive_failures: 0,
        cadence_minutes: cfg.cadence.normalMinutes,
        last_success_at: nowIso,
        last_good_count: presentCount,
        blocked_until: null,
      });
      if (consecutiveBefore >= cfg.cadence.failuresBeforeDegrade) await alert('recovered', `Inventory sync is working again after ${consecutiveBefore} failed cycles.`);
    }
  }

  if (failure) {
    const n = consecutiveBefore + 1;
    status = 'failed_' + failure;
    const why = {
      blocked: 'The dealer site refused the request (403 or a bot-check page). The crawler stopped as asked.',
      robots: "The dealer's robots.txt disallows this crawler. Nothing was fetched.",
      http: 'A page kept failing after retries (2s, 8s, 30s).',
      parse: 'A listing page had content but no vehicles could be read. Raw HTML saved.',
      zero_rows: 'The cycle parsed 0 vehicles. That is a selector break, not an empty lot. Raw HTML saved.',
    }[failure];
    message = `${why} Previous snapshot kept. (${n} failed cycle${n > 1 ? 's' : ''} in a row)`;
    const upd = { consecutive_failures: n };
    if (n >= cfg.cadence.failuresBeforeDegrade) upd.cadence_minutes = cfg.cadence.degradedMinutes;
    if (failure === 'blocked') upd.blocked_until = new Date(now().getTime() + cfg.cadence.blockCooldownMinutes * 60000).toISOString();
    await setState(db, upd);
    if (failure === 'zero_rows' || failure === 'parse') await alert('parser_broken', message);
    if (n === cfg.cadence.failuresBeforeDegrade) await alert('consecutive_failures', message + ` Cadence widened to ${cfg.cadence.degradedMinutes} minutes.`);
  }

  await setState(db, { last_attempt_at: startedAt });
  if (log.length) message = [message, ...log].filter(Boolean).join(' | ');
  await db
    .prepare('UPDATE runs SET finished_at = ?, pages_ok = ?, pages_not_modified = ?, pages_failed = ?, rows_parsed = ?, rows_excluded = ?, rows_kept = ?, added = ?, removed = ?, http_statuses = ?, status = ?, message = ? WHERE id = ?')
    .bind(now().toISOString(), pagesOk, pagesNotModified, pagesFailed, seen.size, rowsExcluded, kept.length, added, removed, JSON.stringify(statuses), status, message || null, runId)
    .run();

  // housekeeping
  await db.batch([
    db.prepare('DELETE FROM raw_pages WHERE id NOT IN (SELECT id FROM raw_pages ORDER BY id DESC LIMIT 60)'),
    db.prepare('DELETE FROM runs WHERE id NOT IN (SELECT id FROM runs ORDER BY id DESC LIMIT 2000)'),
    db.prepare('DELETE FROM alerts WHERE id NOT IN (SELECT id FROM alerts ORDER BY id DESC LIMIT 500)'),
  ]);

  return { runId, status, pagesOk, pagesNotModified, pagesFailed, rowsParsed: seen.size, rowsExcluded, rowsKept: kept.length, added, removed, statuses, message, alerts };
}
