// One-tap capture: Byron browses the dealer's inventory pages himself and taps a
// bookmark. The bookmark opens /capture in a small window and hands it the page
// he is looking at; /capture sends it here, and the cars on it are saved.
// Nothing is fetched from the dealer site by this Worker.
//
//   GET  /capture?key=CAPTURE_KEY        the small window the bookmark opens
//   POST /admin/capture?key=CAPTURE_KEY  { url, html } -> parse + save
//   bookmarklet()                         the bookmark's code (shown on /status)
import { loadConfig } from './config.js';
import { parseListingPage } from './parse.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const sourceHost = (cfg) => {
  try { return new URL(cfg.source.baseUrl).hostname.replace(/^www\./, ''); } catch { return ''; }
};
export const isSourceUrl = (cfg, u) => {
  try {
    const h = new URL(u).hostname;
    const base = sourceHost(cfg);
    return !!base && (h === base || h.endsWith('.' + base));
  } catch { return false; }
};

// Cars are upserted and stamped as seen. A partial pass never removes anything;
// units not seen for CAPTURE_KEEP_DAYS come off the site (see expireUnseen).
const UPSERT = `INSERT INTO vehicles (vin, stock, year, make, model, trim, drivetrain, ext_color, int_color, mileage, price_text, price_cents, status, location, detail_url, photo_url, condition, features, first_seen, last_seen, active, removed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL)
  ON CONFLICT(vin) DO UPDATE SET
    stock = COALESCE(excluded.stock, vehicles.stock), year = COALESCE(excluded.year, vehicles.year),
    make = COALESCE(excluded.make, vehicles.make), model = COALESCE(excluded.model, vehicles.model),
    trim = COALESCE(excluded.trim, vehicles.trim), drivetrain = COALESCE(excluded.drivetrain, vehicles.drivetrain),
    ext_color = COALESCE(excluded.ext_color, vehicles.ext_color), int_color = COALESCE(excluded.int_color, vehicles.int_color),
    mileage = excluded.mileage, price_text = COALESCE(excluded.price_text, vehicles.price_text), price_cents = COALESCE(excluded.price_cents, vehicles.price_cents),
    status = COALESCE(excluded.status, vehicles.status), location = COALESCE(excluded.location, vehicles.location),
    detail_url = COALESCE(excluded.detail_url, vehicles.detail_url), photo_url = COALESCE(excluded.photo_url, vehicles.photo_url),
    condition = excluded.condition, features = COALESCE(excluded.features, vehicles.features),
    last_seen = excluded.last_seen, active = 1, removed_at = NULL`;

export async function ingestCapture(env, { url, html }, { now = () => new Date() } = {}) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const at = now().toISOString();
  if (!isSourceUrl(cfg, url)) return { ok: false, error: `That page isn't on ${sourceHost(cfg)}. Open the dealer's inventory page first, then tap the bookmark.` };
  if (typeof html !== 'string' || html.length < 200) return { ok: false, error: 'The page came through empty. Let it finish loading, then tap again.' };

  const { vehicles } = parseListingPage(html, { pageUrl: url, pageParam: cfg.source.pageParam, excludedLocations: cfg.excludedLocations });
  // Strip markup that rides along in labels (e.g. "Supersonic Red <sup>1</sup>").
  const TEXT = ['stock', 'make', 'model', 'trim', 'drivetrain', 'ext_color', 'int_color', 'price_text', 'status', 'location'];
  for (const v of vehicles) for (const k of TEXT) if (typeof v[k] === 'string') v[k] = v[k].replace(/<sup[^>]*>.*?<\/sup>/gi, '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() || null;
  const excl = cfg.excludedLocations.map((s) => s.toLowerCase());
  const kept = vehicles.filter((v) => !(v.location && excl.some((e) => v.location.toLowerCase().includes(e))));
  const excluded = vehicles.length - kept.length;

  const run = await db.prepare('INSERT INTO runs (started_at, trigger, status) VALUES (?, ?, ?)').bind(at, 'capture', 'running').run();
  const runId = run.meta?.last_row_id;

  if (!vehicles.length) {
    // Keep the page so the parser can be fixed against the real thing.
    await db.prepare('INSERT INTO raw_pages (run_id, page, url, http, reason, html, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(runId, null, url.slice(0, 500), 200, 'capture: no cars found', html.slice(0, 3_000_000), at).run();
    await db.prepare('UPDATE runs SET finished_at = ?, status = ?, message = ? WHERE id = ?')
      .bind(at, 'failed_capture', `No cars found on ${url}. Page saved for repair.`, runId).run();
    return { ok: false, runId, error: "I couldn't read any cars on this page yet. I saved it so the reader can be fixed; nothing on your site changed." };
  }

  const { results: activeRows } = await db.prepare('SELECT vin FROM vehicles WHERE active = 1').all();
  const active = new Set((activeRows || []).map((r) => r.vin));
  for (let i = 0; i < kept.length; i += 50) {
    await db.batch(kept.slice(i, i + 50).map((v) => db.prepare(UPSERT).bind(
      v.vin, v.stock ?? null, v.year ?? null, v.make ?? null, v.model ?? null, v.trim ?? null, v.drivetrain ?? null, v.ext_color ?? null, v.int_color ?? null,
      v.mileage ?? null, v.price_text ?? null, v.price_cents ?? null, v.status ?? null, v.location ?? null, v.detail_url ?? null, v.photo_url ?? null, v.condition,
      v.features?.length ? JSON.stringify(v.features) : null, at, at)));
  }
  const added = kept.filter((v) => !active.has(v.vin)).length;
  // Keep the newest few good pages too, so the reader can be improved against real markup.
  await db.batch([
    db.prepare('INSERT INTO raw_pages (run_id, page, url, http, reason, html, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(runId, null, url.slice(0, 500), 200, 'capture sample', html.slice(0, 3_000_000), at),
    db.prepare("DELETE FROM raw_pages WHERE reason = 'capture sample' AND id NOT IN (SELECT id FROM raw_pages WHERE reason = 'capture sample' ORDER BY id DESC LIMIT 4)"),
  ]);
  await db.batch(Object.entries({ last_success_at: at, last_source: 'capture' }).map(([k, v]) =>
    db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v)));
  const total = (await db.prepare('SELECT COUNT(*) AS n FROM vehicles WHERE active = 1').first())?.n || 0;
  const msg = `Saved ${kept.length} cars (${added} new)` + (excluded ? `, skipped ${excluded} at other stores` : '') + `. ${total} on your site now.`;
  await db.prepare('UPDATE runs SET finished_at = ?, pages_ok = 1, rows_parsed = ?, rows_excluded = ?, rows_kept = ?, added = ?, status = ?, message = ? WHERE id = ?')
    .bind(at, vehicles.length, excluded, kept.length, added, 'ok_capture', `${url} — ${msg}`, runId).run();
  return { ok: true, runId, saved: kept.length, added, excluded, total, message: msg };
}

// Cron: cars nobody has seen for CAPTURE_KEEP_DAYS come off the site.
export async function expireUnseen(env, { now = () => new Date() } = {}) {
  const cfg = loadConfig(env);
  const cutoff = new Date(now() - cfg.captureKeepDays * 86400000).toISOString();
  const r = await env.DB.prepare('UPDATE vehicles SET active = 0, removed_at = ? WHERE active = 1 AND last_seen < ?').bind(now().toISOString(), cutoff).run();
  const hard = new Date(now() - cfg.hardDeleteAfterHours * 3600000).toISOString();
  await env.DB.prepare('DELETE FROM vehicles WHERE active = 0 AND removed_at < ?').bind(hard).run();
  return r.meta?.changes ?? 0;
}

// The small window the bookmark opens. It waits for the page from the tab that
// opened it (only accepted from the dealer's own site), sends it on, shows the result.
export function capturePage(env, key) {
  const cfg = loadConfig(env);
  const host = sourceHost(cfg);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Saving to byronfindscars.com</title><style>body{margin:0;font:600 17px/1.45 system-ui,sans-serif;background:#060607;color:#f2f2f2;display:grid;place-items:center;min-height:100vh;text-align:center;padding:24px;box-sizing:border-box}
.b{max-width:420px}.big{font:800 italic 30px/1.1 system-ui;color:#fff;margin-bottom:10px}.ok{color:#5ad17a}.bad{color:#ff5a5f}small{color:#999;font-weight:400}button{margin-top:16px;background:#e0131c;color:#fff;border:0;padding:12px 20px;font:700 16px system-ui;border-radius:6px}</style></head>
<body><div class="b"><div class="big" id="h">Saving…</div><div id="m">Waiting for the dealer page.</div><button id="c" hidden onclick="window.close()">Back to the dealer page</button></div>
<script>
(function(){var KEY=${JSON.stringify(key)},HOST=${JSON.stringify(host)},done=false;
var h=document.getElementById('h'),m=document.getElementById('m'),c=document.getElementById('c');
function show(ok,t,s){h.textContent=t;h.className='big '+(ok?'ok':'bad');m.innerHTML=s||'';c.hidden=false;if(ok)setTimeout(function(){window.close()},2200)}
function okOrigin(o){try{var x=new URL(o).hostname;return x===HOST||x.slice(-HOST.length-1)==='.'+HOST}catch(e){return false}}
window.addEventListener('message',function(e){if(done||!okOrigin(e.origin)||!e.data||e.data.bfc!==1)return;done=true;
m.textContent='Reading the cars on that page…';
fetch('/admin/capture?key='+encodeURIComponent(KEY),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:e.data.url,html:e.data.html})})
.then(function(r){return r.json()}).then(function(d){d.ok?show(true,d.saved+' cars saved',d.message+'<br><small>Go to the next page and tap again.</small>'):show(false,'Not saved',d.error||'Something went wrong.')})
.catch(function(){show(false,'Not saved','Check your connection and tap again.')})});
if(window.opener){window.opener.postMessage({bfcReady:1},'*')}
setTimeout(function(){if(!done)show(false,'Check the dealer page','If it showed a "saved" message, you are set. If not, tap the bookmark again.')},9000);
})();
</script></body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } });
}

// The bookmark itself. Runs on the dealer page Byron has open: opens the small
// window and, when it says it's ready, hands it this page's address and HTML.
export function bookmarklet(env, key) {
  const cfg = loadConfig(env);
  const origin = cfg.siteUrl;
  const target = `${origin}/capture?key=${encodeURIComponent(key)}`;
  const host = sourceHost(cfg);
  const code = `(function(){var H=${JSON.stringify(host)},O=${JSON.stringify(origin)};
if(location.hostname.slice(-H.length)!==H){alert('Open the Singing River inventory page first, then tap this.');return}
var w=window.open(${JSON.stringify(target)},'bfc','width=440,height=380');
if(!w){alert('Your browser blocked the small window. Allow pop-ups for this site and tap again.');return}
function f(e){if(e.origin!==O||!e.data||!e.data.bfcReady)return;window.removeEventListener('message',f);
w.postMessage({bfc:1,url:location.href,html:document.documentElement.outerHTML},O)}
window.addEventListener('message',f);
window.__bfcT=setTimeout(function(){window.removeEventListener('message',f);
fetch(${JSON.stringify(origin + '/admin/capture?key=' + encodeURIComponent(key))},{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify({url:location.href,html:document.documentElement.outerHTML})})
.then(function(r){return r.json()}).then(function(d){alert(d.ok?d.message+' Go to the next page and tap again.':'Not saved: '+d.error)})
.catch(function(){alert('Not saved: this page would not let the bookmark talk to your site.')})},5000);
var g=function(e){if(e.origin===O&&e.data&&e.data.bfcReady)clearTimeout(window.__bfcT)};window.addEventListener('message',g)})()`;
  return 'javascript:' + encodeURIComponent(code.replace(/\n/g, ''));
}

// Setup page (behind ADMIN_KEY): the bookmark to drag or copy.
export function captureSetupHtml(env, key) {
  const href = bookmarklet(env, key);
  return `<h2>One-tap capture</h2>
<p>Browse Singing River's new-vehicles pages yourself. On each page, tap this bookmark and the cars on it are saved to your site.
Cars you haven't captured for ${loadConfig(env).captureKeepDays} days come off the site, so do a pass once or twice a week.</p>
<p><b>Computer:</b> drag this to your bookmarks bar → <a href="${esc(href)}" style="display:inline-block;background:#e0131c;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none;font-weight:700">Save to BFC</a></p>
<p><b>iPhone:</b> bookmark any page, then edit that bookmark: name it <i>Save to BFC</i> and replace its address with the text below. Then on the dealer page, tap the address bar and choose <i>Save to BFC</i>.</p>
<textarea readonly onclick="this.select()" style="width:100%;height:90px;background:#141417;color:#ddd;border:1px solid #333;font:12px monospace">${esc(href)}</textarea>`;
}
