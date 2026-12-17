// Loads inventory from a file the dealership provides (an inventory export or
// feed in CSV, TSV or JSON) instead of crawling the dealer website.
//   POST /admin/import?key=   body = the file's text (upload form on /status)
//   FEED_URL var/secret        if set, the cron pulls this file each cycle
import { loadConfig } from './config.js';
import { isValidVin, normalizeStatus, normalizeDrivetrain, parsePrice } from './parse.js';
import { getState } from './sync.js';

// Column names seen in dealer exports and feeds, compared lowercased with
// everything but letters and digits removed.
const COLUMNS = {
  vin: ['vin', 'vinnumber', 'vehicleidentificationnumber'],
  stock: ['stock', 'stocknumber', 'stockno', 'stocknum', 'stk'],
  year: ['year', 'modelyear', 'yr'],
  make: ['make', 'manufacturer', 'brand'],
  model: ['model', 'modelname'],
  trim: ['trim', 'series', 'trimlevel', 'style'],
  drivetrain: ['drivetrain', 'drivetype', 'drive', 'drivetrainlong'],
  ext_color: ['exteriorcolor', 'extcolor', 'exterior', 'color', 'colour', 'extcolorgeneric'],
  int_color: ['interiorcolor', 'intcolor', 'interior'],
  mileage: ['mileage', 'miles', 'odometer', 'odo'],
  price: ['internetprice', 'price', 'sellingprice', 'saleprice', 'ourprice', 'askingprice', 'webprice', 'specialprice', 'listprice'],
  msrp: ['msrp', 'stickerprice', 'retailprice'],
  status: ['status', 'vehiclestatus', 'inventorystatus', 'stockstatus'],
  location: ['location', 'lot', 'lotlocation', 'dealer', 'dealername', 'store', 'storename', 'rooftop'],
  photo: ['photourl', 'photo', 'photos', 'imageurl', 'imageurls', 'image', 'images', 'imagelist', 'photourls', 'picture', 'pictures'],
  url: ['vdpurl', 'vdp', 'url', 'link', 'detailurl', 'vehicleurl'],
  condition: ['condition', 'newused', 'type', 'vehicletype', 'inventorytype', 'stocktype'],
  certified: ['certified', 'cpo', 'iscertified'],
};
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIAS = new Map();
for (const [field, names] of Object.entries(COLUMNS)) for (const n of names) if (!ALIAS.has(n)) ALIAS.set(n, field);

// ------------------------------------------------------------------ parsing
export function parseDelimited(text) {
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const delim = [',', '\t', '|', ';'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"' && field === '') q = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  if (rows.length < 1) return [];
  const header = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function records(text) {
  const t = text.trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    let data = JSON.parse(t);
    if (!Array.isArray(data)) data = data.vehicles || data.inventory || data.items || data.results || data.data || [];
    return data;
  }
  return parseDelimited(text);
}

const firstPhoto = (v) => {
  if (Array.isArray(v)) v = v[0];
  if (v && typeof v === 'object') v = v.url || v.src || v.href;
  const s = String(v ?? '').trim();
  const m = s.match(/https?:\/\/[^\s,|;"']+/);
  return m ? m[0] : null;
};
const int = (v) => {
  const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
};
const txt = (v) => {
  const s = String(v ?? '').trim();
  return s && !/^(null|n\/a|-)$/i.test(s) ? s : null;
};

export function parseInventoryFile(text, { excludedLocations = [] } = {}) {
  const raw = records(text);
  const vehicles = [];
  const problems = [];
  const excl = excludedLocations.map((s) => s.toLowerCase());
  let excluded = 0;
  let mapped = null;
  raw.forEach((rec, i) => {
    const f = {};
    for (const [k, v] of Object.entries(rec || {})) {
      const field = ALIAS.get(norm(k));
      if (field && f[field] == null && v != null && v !== '') f[field] = v;
    }
    if (!mapped) mapped = Object.keys(f);
    const vin = String(f.vin ?? '').trim().toUpperCase();
    if (!isValidVin(vin)) { if (problems.length < 20) problems.push(`row ${i + 2}: no valid VIN`); return; }
    const location = txt(f.location);
    if (location && excl.some((e) => location.toLowerCase().includes(e))) { excluded++; return; }
    const mileage = int(f.mileage);
    const condText = norm(f.condition);
    const certified = /^(y|yes|true|1|certified)$/i.test(String(f.certified ?? '').trim()) || condText.includes('cert') || condText.includes('cpo');
    let condition;
    if (condText.includes('new')) condition = 'new';
    else if (condText.includes('used') || condText.includes('preowned') || certified) condition = certified ? 'certified' : 'used';
    else condition = mileage && mileage > 0 ? 'used' : 'new'; // no condition column: mileage decides
    const p = parsePrice(f.price ?? f.msrp ?? null);
    vehicles.push({
      vin,
      stock: txt(f.stock),
      year: int(f.year),
      make: txt(f.make),
      model: txt(f.model),
      trim: txt(f.trim),
      drivetrain: normalizeDrivetrain(f.drivetrain),
      ext_color: txt(f.ext_color),
      int_color: txt(f.int_color),
      mileage,
      price_text: p.price_text || 'Please call for price',
      price_cents: p.price_cents,
      status: normalizeStatus(f.status) || 'In Stock',
      location,
      detail_url: txt(f.url),
      photo_url: firstPhoto(f.photo),
      condition,
    });
  });
  const seen = new Set();
  const unique = vehicles.filter((v) => (seen.has(v.vin) ? false : seen.add(v.vin)));
  return { vehicles: unique, rows: raw.length, excluded, duplicates: vehicles.length - unique.length, problems, columns: mapped || [] };
}

// ------------------------------------------------------------------ applying
const UPSERT = `INSERT INTO vehicles (vin, stock, year, make, model, trim, drivetrain, ext_color, int_color, mileage, price_text, price_cents, status, location, detail_url, photo_url, condition, first_seen, last_seen, active, removed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL)
  ON CONFLICT(vin) DO UPDATE SET stock = excluded.stock, year = excluded.year, make = excluded.make, model = excluded.model,
    trim = excluded.trim, drivetrain = excluded.drivetrain, ext_color = excluded.ext_color, int_color = excluded.int_color,
    mileage = excluded.mileage, price_text = excluded.price_text, price_cents = excluded.price_cents, status = excluded.status,
    location = excluded.location, detail_url = COALESCE(excluded.detail_url, vehicles.detail_url),
    photo_url = COALESCE(excluded.photo_url, vehicles.photo_url), condition = excluded.condition,
    last_seen = excluded.last_seen, active = 1, removed_at = NULL`;

// The file is the whole lot: units not in it come off the site (soft-delete,
// hard-delete after HARD_DELETE_AFTER_HOURS).
export async function importInventory(env, text, { source = 'upload', now = () => new Date() } = {}) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const startedAt = now().toISOString();
  const parsed = parseInventoryFile(text, { excludedLocations: cfg.excludedLocations });
  const { vehicles } = parsed;
  const result = { source, rows: parsed.rows, kept: vehicles.length, excluded: parsed.excluded, duplicates: parsed.duplicates, columns: parsed.columns, problems: parsed.problems };

  const run = await db.prepare('INSERT INTO runs (started_at, trigger, status) VALUES (?, ?, ?)').bind(startedAt, 'import:' + source, 'running').run();
  const runId = run.meta?.last_row_id;
  const finish = async (status, message, added = 0, removed = 0) => {
    await db.prepare('UPDATE runs SET finished_at = ?, rows_parsed = ?, rows_excluded = ?, rows_kept = ?, added = ?, removed = ?, status = ?, message = ? WHERE id = ?')
      .bind(now().toISOString(), parsed.rows, parsed.excluded, vehicles.length, added, removed, status, message, runId).run();
    return { ...result, runId, status, message, added, removed };
  };

  if (!vehicles.length) {
    return finish('failed_import', `No vehicles with a valid VIN were found. Columns recognised: ${parsed.columns.join(', ') || 'none'}. Nothing on the site was changed.`);
  }

  const { results: activeRows } = await db.prepare('SELECT vin FROM vehicles WHERE active = 1').all();
  const activeSet = new Set((activeRows || []).map((r) => r.vin));
  for (let i = 0; i < vehicles.length; i += 50) {
    await db.batch(vehicles.slice(i, i + 50).map((v) => db.prepare(UPSERT).bind(
      v.vin, v.stock, v.year, v.make, v.model, v.trim, v.drivetrain, v.ext_color, v.int_color, v.mileage,
      v.price_text, v.price_cents, v.status, v.location, v.detail_url, v.photo_url, v.condition, startedAt, startedAt)));
  }
  const added = vehicles.filter((v) => !activeSet.has(v.vin)).length;
  // A feed that suddenly shrinks is more likely truncated than a sold-out lot.
  const prevGood = +((await getState(db)).last_good_count || 0);
  const held = source === 'feed' && prevGood > 0 && vehicles.length < prevGood * (1 - cfg.dropAlertFraction);
  let removed = 0;
  if (!held) {
    const del = await db.prepare('UPDATE vehicles SET active = 0, removed_at = ? WHERE active = 1 AND last_seen < ?').bind(startedAt, startedAt).run();
    removed = del.meta?.changes ?? 0;
  }
  const cutoff = new Date(now() - cfg.hardDeleteAfterHours * 3600000).toISOString();
  await db.prepare('DELETE FROM vehicles WHERE active = 0 AND removed_at < ?').bind(cutoff).run();

  await db.batch(Object.entries({ last_success_at: startedAt, last_source: source, last_good_count: vehicles.length }).map(([k, v]) =>
    db.prepare('INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v))));

  const notes = [`Loaded ${vehicles.length} units from ${source}`];
  if (held) notes.push(`removals held: ${vehicles.length} units vs ${prevGood} last time`);
  if (parsed.excluded) notes.push(`${parsed.excluded} excluded by location`);
  if (parsed.problems.length) notes.push(parsed.problems.slice(0, 5).join('; '));
  return finish('ok', notes.join('. '), added, removed);
}

// Cron: pull FEED_URL if one is configured.
export async function importFromFeed(env, { fetchImpl = fetch } = {}) {
  const url = (env.FEED_URL || '').trim();
  if (!url) return null;
  const res = await fetchImpl(url, { headers: { 'User-Agent': loadConfig(env).source.userAgent } });
  if (!res.ok) {
    await env.DB.prepare('INSERT INTO runs (started_at, finished_at, trigger, status, message) VALUES (?, ?, ?, ?, ?)')
      .bind(new Date().toISOString(), new Date().toISOString(), 'import:feed', 'failed_import', `Feed returned HTTP ${res.status}. Previous inventory kept.`).run();
    return { status: 'failed_import', http: res.status };
  }
  return importInventory(env, await res.text(), { source: 'feed' });
}

