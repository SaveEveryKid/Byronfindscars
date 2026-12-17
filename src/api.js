import { loadConfig } from './config.js';
import { getState } from './sync.js';

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60, s-maxage=120, stale-while-revalidate=600', ...extra },
  });

const SORTS = {
  recent: 'first_seen DESC, vin',
  price_asc: 'price_cents IS NULL, price_cents ASC, vin',
  price_desc: 'price_cents IS NULL, price_cents DESC, vin',
  year_desc: 'year DESC, model, vin',
  miles_asc: 'mileage IS NULL, mileage ASC, vin',
  model: 'model_base, year DESC, vin',
};

async function freshness(db, cfg) {
  const st = await getState(db);
  const last = st.last_success_at || null;
  const limitMs = (st.last_source === 'upload' || st.last_source === 'capture') ? cfg.importStaleAfterHours * 3600000 : cfg.staleAfterMinutes * 60000;
  const stale = !last || Date.now() - new Date(last) > limitMs;
  return { last_success_at: last, last_attempt_at: st.last_attempt_at || null, stale };
}

// GET /api/inventory
//   condition=new|used|certified   body=Car,SUV   model=Tacoma,RAV4   trim=   make=
//   drivetrain=AWD,4WD   fuel=Hybrid   engine=   transmission=   color=Black,White
//   feature=Leather seats,Sunroof / moonroof (must have all)   third_row=1
//   min_price= max_price= (dollars)   year_min= year_max=   max_miles=
//   q=  status=  include_hidden=1  sort=price_asc (default)  page=  per_page=
// Each facet is counted with every other filter applied, so its numbers are what
// you'd get by picking that option.
const LIST_DIMS = { body: 'body', model: 'model_base', trim: 'trim', make: 'make', drivetrain: 'drivetrain', fuel: 'fuel', engine: 'engine', transmission: 'transmission', color: 'color_family' };

export async function inventory(request, env) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const u = new URL(request.url);
  const q = (k) => (u.searchParams.get(k) || '').trim();
  const list = (k) => q(k).split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
  const num = (k) => { const n = parseFloat(q(k).replace(/[^\d.]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; };

  // conds: [dimension, sql, args]; a facet ignores its own dimension.
  const conds = [['active', 'active = 1', []]];
  const add = (dim, sql, ...a) => conds.push([dim, sql, a]);

  const statusParam = list('status');
  if (statusParam.length) add('status', `status IN (${statusParam.map(() => '?').join(',')})`, ...statusParam);
  else if (q('include_hidden') !== '1' && cfg.hiddenStatusesByDefault.length)
    add('status', `(status IS NULL OR status NOT IN (${cfg.hiddenStatusesByDefault.map(() => '?').join(',')}))`, ...cfg.hiddenStatusesByDefault);

  const cond = q('condition').toLowerCase();
  if (cond === 'new') add('condition', "condition = 'new'");
  else if (cond === 'used') add('condition', "condition IN ('used','certified')");
  else if (cond === 'certified') add('condition', "condition = 'certified'");

  for (const [k, col] of Object.entries(LIST_DIMS)) {
    const vals = list(k);
    if (vals.length) add(k, `${col} IN (${vals.map(() => '?').join(',')})`, ...vals);
  }
  if (q('third_row') === '1') add('third_row', 'third_row = 1');
  for (const f of list('feature')) add('feature', 'features LIKE ?', `%${JSON.stringify(f).slice(0, -1)}"%`);
  const minP = num('min_price'), maxP = num('max_price');
  if (minP) add('price', 'price_cents >= ?', Math.round(minP * 100));
  if (maxP) add('price', 'price_cents <= ?', Math.round(maxP * 100));
  const yMin = num('year_min'), yMax = num('year_max');
  if (yMin) add('year', 'year >= ?', yMin);
  if (yMax) add('year', 'year <= ?', yMax);
  const maxMiles = num('max_miles');
  if (maxMiles) add('miles', '(mileage IS NULL OR mileage <= ?)', maxMiles);
  const text = q('q').slice(0, 80);
  if (text) {
    for (const word of text.split(/\s+/).slice(0, 6)) {
      add('q', "(COALESCE(year,'') || ' ' || COALESCE(make,'') || ' ' || COALESCE(model,'') || ' ' || COALESCE(trim,'') || ' ' || COALESCE(stock,'') || ' ' || vin || ' ' || COALESCE(ext_color,'') || ' ' || COALESCE(body,'') || ' ' || COALESCE(fuel,'') || ' ' || COALESCE(engine,'') || ' ' || COALESCE(drivetrain,'') || ' ' || COALESCE(features,'')) LIKE ?", `%${word}%`);
    }
  }

  const where = (skip) => {
    const c = conds.filter(([d]) => !skip || d !== skip);
    return [c.map(([, sql]) => sql).join(' AND '), c.flatMap(([, , a]) => a)];
  };
  const facet = async (dim, col, order = 'n DESC, v') => {
    const [w, a] = where(dim);
    const { results } = await db.prepare(`SELECT ${col} AS v, COUNT(*) AS n FROM vehicles WHERE ${w} AND ${col} IS NOT NULL AND ${col} != '' GROUP BY ${col} ORDER BY ${order}`).bind(...a).all();
    return results || [];
  };

  const perPage = Math.min(Math.max(parseInt(q('per_page') || '24', 10) || 24, 1), 60);
  const page = Math.max(parseInt(q('page') || '1', 10) || 1, 1);
  const sort = SORTS[q('sort')] || SORTS.price_asc;
  const [W, A] = where(null);
  const cols = 'vin, stock, year, make, model, model_base, trim, drivetrain, ext_color, int_color, color_family, mileage, price_text, price_cents, status, location, detail_url, photo_url, condition, body, fuel, engine, transmission, third_row, features, first_seen, last_seen';

  const [count, items, body, model, trim, make, drivetrain, fuel, engine, transmission, color, conditions, statuses, years, prices, miles, thirdRow, featRows, fresh] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM vehicles WHERE ${W}`).bind(...A).first(),
    db.prepare(`SELECT ${cols} FROM vehicles WHERE ${W} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(...A, perPage, (page - 1) * perPage).all(),
    facet('body', 'body'),
    facet('model', 'model_base'),
    list('model').length ? facet('trim', 'trim') : Promise.resolve([]),
    facet('make', 'make'),
    facet('drivetrain', 'drivetrain'),
    facet('fuel', 'fuel'),
    facet('engine', 'engine'),
    facet('transmission', 'transmission'),
    facet('color', 'color_family'),
    (async () => { const [w, a] = where('condition'); return (await db.prepare(`SELECT condition, COUNT(*) AS n FROM vehicles WHERE ${w} GROUP BY condition`).bind(...a).all()).results || []; })(),
    db.prepare('SELECT status, COUNT(*) AS n FROM vehicles WHERE active = 1 GROUP BY status').all(),
    (async () => { const [w, a] = where('year'); return db.prepare(`SELECT MIN(year) AS min, MAX(year) AS max FROM vehicles WHERE ${w}`).bind(...a).first(); })(),
    (async () => { const [w, a] = where('price'); return db.prepare(`SELECT MIN(price_cents) AS min, MAX(price_cents) AS max FROM vehicles WHERE ${w} AND price_cents IS NOT NULL`).bind(...a).first(); })(),
    (async () => { const [w, a] = where('miles'); return db.prepare(`SELECT MAX(mileage) AS max FROM vehicles WHERE ${w}`).bind(...a).first(); })(),
    (async () => { const [w, a] = where('third_row'); return db.prepare(`SELECT COUNT(*) AS n FROM vehicles WHERE ${w} AND third_row = 1`).bind(...a).first(); })(),
    (async () => { const [w, a] = where('feature'); return (await db.prepare(`SELECT features FROM vehicles WHERE ${w} AND features IS NOT NULL`).bind(...a).all()).results || []; })(),
    freshness(db, cfg),
  ]);
  const featCount = new Map();
  for (const r of featRows) { try { for (const f of JSON.parse(r.features)) featCount.set(f, (featCount.get(f) || 0) + 1); } catch {} }
  const total = count?.n || 0;
  const out = (items.results || []).map((v) => ({ ...v, features: v.features ? JSON.parse(v.features) : [] }));
  // "models" keeps the old shape for the shop-by-model tiles and the search bar.
  const models = model.map((m) => ({ make: null, model: m.v, n: m.n }));
  return json({
    items: out,
    total,
    page,
    per_page: perPage,
    pages: Math.max(1, Math.ceil(total / perPage)),
    sort: Object.keys(SORTS).find((k) => SORTS[k] === sort),
    facets: {
      models, conditions, statuses: statuses.results || [],
      body, model, trim, make, drivetrain, fuel, engine, transmission, color,
      third_row: thirdRow?.n || 0,
      features: [...featCount].map(([v, n]) => ({ v, n })).sort((a, b) => b.n - a.n),
      year: years || {}, price: prices ? { min: prices.min != null ? Math.floor(prices.min / 100) : null, max: prices.max != null ? Math.ceil(prices.max / 100) : null } : {}, miles: miles || {},
    },
    hidden_statuses: cfg.hiddenStatusesByDefault,
    fee_disclosure: cfg.feeDisclosure,
    ...fresh,
  });
}

// GET /api/status — small, public: is the data fresh and how much is there.
export async function status(request, env) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const [fresh, n, last] = await Promise.all([
    freshness(db, cfg),
    db.prepare('SELECT COUNT(*) AS n FROM vehicles WHERE active = 1').first(),
    db.prepare("SELECT status, finished_at FROM runs WHERE status != 'running' ORDER BY id DESC LIMIT 1").first(),
  ]);
  return json({ ...fresh, active_units: n?.n || 0, last_run: last || null, fee_disclosure: cfg.feeDisclosure }, 200, { 'cache-control': 'public, max-age=30' });
}
