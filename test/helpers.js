import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

// ---------------------------------------------------------------- fake D1
export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const norm = (a) => a.map((x) => (x === undefined ? null : typeof x === 'boolean' ? (x ? 1 : 0) : x));
  const make = (sql, args = []) => ({
    bind: (...a) => make(sql, a),
    run: async () => {
      const r = db.prepare(sql).run(...norm(args));
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
    all: async () => ({ success: true, results: db.prepare(sql).all(...norm(args)) }),
    first: async (col) => {
      const r = db.prepare(sql).get(...norm(args));
      return r == null ? null : col ? r[col] : r;
    },
  });
  return {
    raw: db,
    prepare: (sql) => make(sql),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

// ------------------------------------------------------------ VIN factory
const TR = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
const W = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
export function makeVin(seed) {
  const prefixes = ['4T1DAACK', 'JTMRWRFV', '5TFLA5DB', '1C4RJKBG', '1HGCY1F3', '1N4BL4BV', '3TMLB5JN'];
  let s = prefixes[seed % prefixes.length] + '0' + 'S' + 'U' + String(100000 + seed).padStart(6, '0');
  const chars = s.split('');
  let sum = 0;
  for (let i = 0; i < 17; i++) if (i !== 8) sum += (/\d/.test(chars[i]) ? +chars[i] : TR[chars[i]]) * W[i];
  chars[8] = sum % 11 === 10 ? 'X' : String(sum % 11);
  return chars.join('');
}

// -------------------------------------------------------- synthetic lot
const MODELS = [['Toyota', 'Camry', 'LE'], ['Toyota', 'RAV4', 'XLE Premium'], ['Toyota', 'Tacoma', 'TRD Off-Road'], ['Toyota', 'Highlander', 'Limited'], ['Toyota', 'Grand Highlander', 'XLE'], ['Toyota', '4Runner', 'SR5'], ['Toyota', 'Tundra', 'SR5'], ['Toyota', 'Corolla Cross', 'L'], ['Honda', 'Accord', 'EX'], ['Nissan', 'Rogue', 'SV'], ['Jeep', 'Grand Cherokee', 'Laredo'], ['Chevrolet', 'Silverado 1500', 'LT']];
const STORES = ['Singing River Toyota', 'Singing River Chrysler Dodge Jeep Ram', 'Singing River Honda', 'Singing River Nissan'];
export function makeLot(total = 574, georgia = 115) {
  const lot = [];
  for (let i = 0; i < total; i++) {
    const [make, model, trim] = MODELS[i % MODELS.length];
    const used = i % 5 === 0;
    const isGa = i % 5 === 3 && lot.filter((v) => v.location.startsWith('Steve')).length < georgia;
    lot.push({
      vin: makeVin(i),
      stock: (used ? 'U' : 'T') + (5000 + i),
      year: used ? 2021 + (i % 3) : 2026,
      make,
      model: isGa ? 'Silverado 1500' : model,
      trim,
      drivetrain: ['FWD', 'AWD', '4WD', 'RWD'][i % 4],
      ext: ['Ice Cap', 'Midnight Black Metallic', 'Supersonic Red', 'Lunar Rock'][i % 4],
      int: ['Black', 'Graphite', 'Boulder'][i % 3],
      mileage: used ? 12000 + i * 37 : null,
      price: i % 17 === 0 ? 'Please call for price' : 25000 + i * 91,
      status: i % 23 === 0 ? 'Build Phase' : i % 19 === 0 ? 'In Transit' : i % 29 === 0 ? 'Sale Pending' : 'In Stock',
      location: isGa ? 'Steve Rayman Chevrolet' : STORES[i % STORES.length],
    });
  }
  return lot;
}

export function cardHtml(v) {
  const slug = `${v.mileage ? 'used' : 'new'}-${v.year}-${v.make}-${v.model}-${v.trim}-${v.vin}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const price = typeof v.price === 'number' ? `<span class="price-label">Selling Price</span> <span class="price">$${v.price.toLocaleString('en-US')}</span><span class="msrp">MSRP $${(v.price + 1500).toLocaleString('en-US')}</span>` : `<span class="price">${v.price}</span>`;
  return `
  <div class="vehicle-card" data-vehicle-vin="${v.vin}">
    <a href="/inventory/${slug}/"><img data-src="https://di-uploads-pod37.dealerinspire.com/singingrivertoyota/uploads/2026/01/${v.vin.toLowerCase()}-1.jpg" alt=""></a>
    <img src="https://di-uploads-pod37.dealerinspire.com/logo-badge.png">
    <h2 class="vehicle-title"><a href="/inventory/${slug}/">${v.mileage ? 'Used' : 'New'} ${v.year} ${v.make} ${v.model} ${v.trim}</a></h2>
    <ul class="specs">
      <li>Stock #: ${v.stock}</li><li>VIN: ${v.vin}</li>
      <li>Ext. Color: ${v.ext}</li><li>Int. Color: ${v.int}</li>
      <li>Drivetrain: ${v.drivetrain}</li>
      ${v.mileage ? `<li>Mileage: ${v.mileage.toLocaleString('en-US')} mi</li>` : ''}
      <li>Location: ${v.location}</li>
    </ul>
    <span class="status-badge">${v.status}</span>
    <div class="pricing">${price}</div>
  </div>`;
}

export function listingPage(vehicles, { page, pages, total, withPager = true, redesign = false }) {
  const pager = withPager ? `<nav class="pagination">${Array.from({ length: pages }, (_, i) => `<a href="/new-vehicles/?_p=${i + 1}">${i + 1}</a>`).join('')}</nav>` : '';
  const body = redesign
    ? vehicles.map((v) => `<article class="srp-tile"><h3>${v.year} ${v.make} ${v.model}</h3><p>Ask about this one</p></article>`).join('')
    : vehicles.map(cardHtml).join('');
  return `<!doctype html><html><head><title>New Vehicles | Singing River</title></head><body>
  <header><a href="/">Home</a></header><div class="results-count">${total} Vehicles</div>
  <main>${body}</main>${pager}<footer>© Dealer</footer></body></html>`;
}

// A fake dealer site. Tracks concurrency and every request it sees.
export function fakeDealer({ lot, perPage = 20, robots = 'User-agent: *\nDisallow: /wp-content/uploads/inventory/\n', withPager = true } = {}) {
  const st = { lot, inFlight: 0, maxInFlight: 0, requests: [], mode: 'ok', failAfterPage: null, lastModified: 'Wed, 16 Dec 2026 12:00:00 GMT', supports304: false, redesign: false };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    st.requests.push({ url: u.pathname + u.search, headers: init.headers || {} });
    st.inFlight++;
    st.maxInFlight = Math.max(st.maxInFlight, st.inFlight);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (st.mode === 'down') throw new TypeError('fetch failed');
      if (st.mode === 'blocked') return new Response('<html><title>Attention Required! | Cloudflare</title>Sorry, you have been blocked</html>', { status: 403 });
      if (u.pathname === '/robots.txt') return new Response(robots, { status: 200 });
      const p = +(u.searchParams.get('_p') || 1);
      if (st.failAfterPage && p > st.failAfterPage) throw new TypeError('fetch failed');
      if (st.supports304 && init.headers?.['If-Modified-Since'] === st.lastModified) return new Response(null, { status: 304 });
      const pages = Math.max(1, Math.ceil(st.lot.length / perPage));
      const pp = Math.min(p, pages); // out-of-range pages repeat the last page
      const slice = st.lot.slice((pp - 1) * perPage, pp * perPage);
      return new Response(listingPage(slice, { page: pp, pages, total: st.lot.length, withPager, redesign: st.redesign }), {
        status: 200,
        headers: { 'content-type': 'text/html', 'last-modified': st.lastModified },
      });
    } finally {
      st.inFlight--;
    }
  };
  return { st, fetchImpl };
}

export function testEnv(db, extra = {}) {
  return {
    DB: db,
    SOURCE_BASE_URL: 'https://dealer.test',
    SOURCE_LIST_PATH: '/new-vehicles/',
    EXCLUDED_LOCATIONS: '["Steve Rayman Chevrolet"]',
    ALERT_WEBHOOK_URL: 'https://hooks.test/alert',
    ADMIN_KEY: 'k',
    ...extra,
  };
}

// fetch that serves the dealer AND captures webhook alerts
export function withHooks(dealerFetch, sink) {
  return async (url, init) => {
    if (String(url).startsWith('https://hooks.test/')) {
      sink.push(JSON.parse(init.body));
      return new Response('ok');
    }
    return dealerFetch(url, init);
  };
}
