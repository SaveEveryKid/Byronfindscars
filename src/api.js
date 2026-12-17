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
  model: 'model, year DESC, vin',
};

async function freshness(db, cfg) {
  const st = await getState(db);
  const last = st.last_success_at || null;
  const limitMs = (st.last_source === 'upload' || st.last_source === 'capture') ? cfg.importStaleAfterHours * 3600000 : cfg.staleAfterMinutes * 60000;
  const stale = !last || Date.now() - new Date(last) > limitMs;
  return { last_success_at: last, last_attempt_at: st.last_attempt_at || null, stale };
}

// GET /api/inventory?condition=&model=&make=&q=&status=&include_hidden=&sort=&page=&per_page=
export async function inventory(request, env) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const u = new URL(request.url);
  const q = (k) => (u.searchParams.get(k) || '').trim();

  const where = ['active = 1'];
  const args = [];
  const facetWhere = ['active = 1'];
  const facetArgs = [];
  const both = (sql, ...a) => { where.push(sql); args.push(...a); facetWhere.push(sql); facetArgs.push(...a); };

  // Hidden statuses (Build Phase by default) stay hidden unless asked for.
  const statusParam = q('status');
  if (statusParam) {
    const list = statusParam.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 6);
    both(`status IN (${list.map(() => '?').join(',')})`, ...list);
  } else if (q('include_hidden') !== '1' && cfg.hiddenStatusesByDefault.length) {
    both(`(status IS NULL OR status NOT IN (${cfg.hiddenStatusesByDefault.map(() => '?').join(',')}))`, ...cfg.hiddenStatusesByDefault);
  }

  const cond = q('condition').toLowerCase();
  if (cond === 'new') both("condition = 'new'");
  else if (cond === 'used') both("condition IN ('used','certified')");
  else if (cond === 'certified') both("condition = 'certified'");

  const text = q('q').slice(0, 80);
  if (text) {
    for (const word of text.split(/\s+/).slice(0, 6)) {
      both("(COALESCE(year,'') || ' ' || COALESCE(make,'') || ' ' || COALESCE(model,'') || ' ' || COALESCE(trim,'') || ' ' || COALESCE(stock,'') || ' ' || vin || ' ' || COALESCE(ext_color,'') || ' ' || COALESCE(drivetrain,'')) LIKE ?", `%${word}%`);
    }
  }
  // model/make narrow the list but not the model facet (so the chips stay usable)
  if (q('make')) { where.push('make = ?'); args.push(q('make')); }
  if (q('model')) { where.push('model = ?'); args.push(q('model')); }

  const perPage = Math.min(Math.max(parseInt(q('per_page') || '24', 10) || 24, 1), 60);
  const page = Math.max(parseInt(q('page') || '1', 10) || 1, 1);
  const sort = SORTS[q('sort')] || SORTS.recent;

  const W = where.join(' AND ');
  const FW = facetWhere.join(' AND ');
  const cols = 'vin, stock, year, make, model, trim, drivetrain, ext_color, int_color, mileage, price_text, price_cents, status, location, detail_url, photo_url, condition, first_seen, last_seen';
  const [count, items, models, conditions, statuses, fresh] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM vehicles WHERE ${W}`).bind(...args).first(),
    db.prepare(`SELECT ${cols} FROM vehicles WHERE ${W} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(...args, perPage, (page - 1) * perPage).all(),
    db.prepare(`SELECT make, model, COUNT(*) AS n FROM vehicles WHERE ${FW} AND model IS NOT NULL GROUP BY make, model ORDER BY n DESC, model`).bind(...facetArgs).all(),
    db.prepare(`SELECT condition, COUNT(*) AS n FROM vehicles WHERE active = 1 GROUP BY condition`).all(),
    db.prepare(`SELECT status, COUNT(*) AS n FROM vehicles WHERE active = 1 GROUP BY status`).all(),
    freshness(db, cfg),
  ]);
  const total = count?.n || 0;
  return json({
    items: items.results || [],
    total,
    page,
    per_page: perPage,
    pages: Math.max(1, Math.ceil(total / perPage)),
    facets: { models: models.results || [], conditions: conditions.results || [], statuses: statuses.results || [] },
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
