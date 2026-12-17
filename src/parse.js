// Listing-page parser for a dealer inventory results page (VRP/SRP).
//
// It has never seen the real page (the dealer's site blocks automated reads from
// the build environment), so it does not depend on one class name. It collects
// vehicles three ways and merges them by VIN:
//   1. JSON embedded in the page: JSON-LD, application/json, window.__X__ = {...}
//   2. JSON in HTML attributes, e.g. data-vehicle='{...}'
//   3. The visible card text around each VIN (labels like "Stock #", "Ext. Color")
// A page that has content but yields no VINs is a parse failure: the caller saves
// the raw HTML so the selectors can be repaired without crawling again.

import { featuresFrom } from './enrich.js';

const VIN_RE = /\b[A-HJ-NPR-Z0-9]{17}\b/g;

// --- VIN check digit (position 9). Filters out 17-character tokens that aren't VINs.
const TRANSLIT = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
const WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
export function isValidVin(v) {
  if (typeof v !== 'string') return false;
  v = v.toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return false;
  if (!/[A-Z]/.test(v) || !/\d/.test(v)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const c = v[i];
    const n = /\d/.test(c) ? +c : TRANSLIT[c];
    sum += n * WEIGHTS[i];
  }
  const check = sum % 11 === 10 ? 'X' : String(sum % 11);
  return v[8] === check;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#039': "'", reg: '®', trade: '™', mdash: '—', ndash: '–' };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9#]+);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k[0] === '#') {
      const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return m;
  });
}

const toText = (html) =>
  decodeEntities(
    html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|dt|dd|span|td|tr|a|button)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

// ---------------------------------------------------------------- normalizers
const clean = (v) => {
  if (v == null) return null;
  if (typeof v === 'object') return null;
  const s = decodeEntities(String(v)).replace(/\s+/g, ' ').trim();
  return s && !/^(null|undefined|n\/a|-)$/i.test(s) ? s : null;
};

export function normalizeStatus(s) {
  const t = clean(s);
  if (!t) return null;
  if (/in[\s_-]*stock|available|on[\s_-]*lot/i.test(t)) return 'In Stock';
  if (/transit|en[\s_-]*route|arriving/i.test(t)) return 'In Transit';
  if (/build|allocat|production|pipeline/i.test(t)) return 'Build Phase';
  if (/pending|sold|hold/i.test(t)) return 'Sale Pending';
  return t;
}

export function parsePrice(v) {
  if (v == null) return { price_text: null, price_cents: null };
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v <= 0) return { price_text: null, price_cents: null };
    return { price_text: '$' + Math.round(v).toLocaleString('en-US'), price_cents: Math.round(v * 100) };
  }
  const t = clean(v);
  if (!t) return { price_text: null, price_cents: null };
  const m = t.match(/\$?\s*(\d{1,3}(?:,\d{3})+|\d{4,})(?:\.(\d{2}))?/);
  if (m) {
    const dollars = parseInt(m[1].replace(/,/g, ''), 10);
    if (dollars > 0) return { price_text: '$' + dollars.toLocaleString('en-US'), price_cents: dollars * 100 + (m[2] ? +m[2] : 0) };
  }
  // "Please call for price" and similar are kept as text.
  return { price_text: t, price_cents: null };
}

const toInt = (v) => {
  if (v == null || v === '') return null;
  if (typeof v === 'object') v = v.value ?? v.amount ?? null;
  const n = parseInt(String(v).replace(/[^\d]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
};

const MAKES = ['Toyota', 'Lexus', 'Honda', 'Acura', 'Nissan', 'Infiniti', 'Chrysler', 'Dodge', 'Jeep', 'Ram', 'Chevrolet', 'GMC', 'Buick', 'Cadillac', 'Ford', 'Lincoln', 'Hyundai', 'Kia', 'Genesis', 'Mazda', 'Subaru', 'Mitsubishi', 'Volkswagen', 'Audi', 'BMW', 'Mercedes-Benz', 'Volvo', 'Tesla', 'Porsche', 'Land Rover', 'Jaguar', 'Mini', 'Fiat', 'Alfa Romeo', 'Polestar', 'Rivian', 'Scion', 'Pontiac', 'Saturn', 'Mercury'];
const MULTIWORD_MODELS = ['Grand Highlander', 'Corolla Cross', 'Land Cruiser', 'Crown Signia', 'Grand Cherokee', 'Grand Wagoneer', 'Grand Caravan', 'Santa Fe', 'Santa Cruz', 'Range Rover', 'Model 3', 'Model Y', 'Model S', 'Model X', 'Town & Country', 'Pacifica Hybrid', 'Ram 1500', 'Ram 2500', 'Ram 3500', 'Rogue Sport', 'Silverado 1500', 'Silverado 2500HD', 'Sierra 1500', 'F-150', 'Super Duty', 'Bronco Sport', 'Mustang Mach-E', 'CR-V', 'HR-V', 'BR-V', 'CX-5', 'CX-30', 'CX-50', 'CX-90'];

export function splitTitle(title) {
  const t = clean(title);
  if (!t) return {};
  const m = t.match(/\b((?:19|20)\d{2})\s+(.+)$/);
  if (!m) return {};
  const year = +m[1];
  let rest = m[2];
  const make = MAKES.find((mk) => rest.toLowerCase().startsWith(mk.toLowerCase() + ' '));
  if (!make) return { year };
  rest = rest.slice(make.length).trim();
  let model = MULTIWORD_MODELS.find((md) => rest.toLowerCase().startsWith(md.toLowerCase()));
  if (!model) model = rest.split(' ')[0];
  else model = rest.slice(0, model.length);
  const trim = rest.slice(model.length).trim() || null;
  return { year, make, model, trim };
}

const DRIVETRAIN_RE = /\b(AWD|FWD|RWD|4WD|4x4|4x2|2WD|All[- ]Wheel Drive|Front[- ]Wheel Drive|Rear[- ]Wheel Drive|Four[- ]Wheel Drive|2-Wheel Drive|4-Wheel Drive)\b/i;
export function normalizeDrivetrain(s) {
  const t = clean(s);
  if (!t) return null;
  const m = t.match(DRIVETRAIN_RE);
  if (!m) return null;
  const k = m[1].toLowerCase().replace(/[-\s]/g, '');
  if (k === 'allwheeldrive') return 'AWD';
  if (k === 'frontwheeldrive') return 'FWD';
  if (k === 'rearwheeldrive') return 'RWD';
  if (k === 'fourwheeldrive' || k === '4wheeldrive') return '4WD';
  if (k === '2wheeldrive') return '2WD';
  return m[1].toUpperCase();
}

const absUrl = (u, base) => {
  const s = clean(u);
  if (!s) return null;
  try {
    return new URL(s, base).toString();
  } catch {
    return null;
  }
};

// -------------------------------------------------------- strategy 1 + 2: JSON
const pick = (o, keys) => {
  for (const k of Object.keys(o)) {
    if (keys.includes(k.toLowerCase())) {
      const v = o[k];
      if (v != null && v !== '') return v;
    }
  }
  return null;
};
const nameOf = (v) => (v && typeof v === 'object' ? v.name ?? v.value ?? v.label ?? null : v);
const firstImage = (v) => {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return firstImage(v[0]);
  if (typeof v === 'object') return v.url ?? v.src ?? v.uri ?? v.contentUrl ?? null;
  return null;
};

function fromJsonObject(o, baseUrl) {
  const vinRaw = pick(o, ['vin', 'vehicleidentificationnumber', 'vin_number', 'vinnumber']);
  const vin = typeof vinRaw === 'string' ? vinRaw.trim().toUpperCase() : null;
  if (!isValidVin(vin)) return null;

  const offers = pick(o, ['offers']);
  const offer = Array.isArray(offers) ? offers[0] : offers;
  const priceRaw =
    pick(o, ['final_price', 'finalprice', 'internet_price', 'internetprice', 'sale_price', 'saleprice', 'selling_price', 'sellingprice', 'our_price', 'ourprice', 'price', 'displayprice', 'display_price', 'pricedisplay']) ??
    (offer && typeof offer === 'object' ? offer.price ?? null : null);
  const price = parsePrice(typeof priceRaw === 'object' && priceRaw ? priceRaw.value ?? priceRaw.amount ?? null : priceRaw);

  const mileageRaw = pick(o, ['mileage', 'miles', 'odometer', 'mileagefromodometer']);
  const title = clean(pick(o, ['title', 'name', 'vehicle_title', 'vehicletitle', 'heading']));
  const fromTitle = splitTitle(title);

  const availability = pick(o, ['status', 'inventory_status', 'inventorystatus', 'availability', 'vehiclestatus', 'vehicle_status', 'stocktype', 'stock_status']) ?? (offer && typeof offer === 'object' ? offer.availability : null);

  return {
    vin,
    stock: clean(pick(o, ['stock', 'stocknumber', 'stock_number', 'stockno', 'stock_no', 'sku'])),
    year: toInt(pick(o, ['year', 'modelyear', 'model_year', 'vehiclemodeldate'])) ?? fromTitle.year ?? null,
    make: clean(nameOf(pick(o, ['make', 'brand', 'manufacturer']))) ?? fromTitle.make ?? null,
    model: clean(nameOf(pick(o, ['model', 'model_name', 'modelname']))) ?? fromTitle.model ?? null,
    trim: clean(pick(o, ['trim', 'trim_level', 'trimlevel', 'vehicleconfiguration', 'series'])) ?? fromTitle.trim ?? null,
    drivetrain: normalizeDrivetrain(pick(o, ['drivetrain', 'drive_train', 'drivetype', 'drive_type', 'driveline', 'drivewheelconfiguration'])),
    ext_color: clean(nameOf(pick(o, ['exterior_color', 'exteriorcolor', 'ext_color', 'extcolor', 'color', 'colorexterior', 'generic_exterior_color']))),
    int_color: clean(nameOf(pick(o, ['interior_color', 'interiorcolor', 'int_color', 'intcolor', 'vehicleinteriorcolor', 'colorinterior']))),
    mileage: mileageRaw == null ? null : toInt(mileageRaw),
    ...price,
    status: normalizeStatus(nameOf(availability)),
    location: clean(nameOf(pick(o, ['location', 'location_name', 'locationname', 'dealer_name', 'dealername', 'store', 'store_name', 'storename', 'dealership', 'seller', 'rooftop']))),
    detail_url: absUrl(pick(o, ['link', 'url', 'vdp_url', 'vdpurl', 'detail_url', 'detailurl', 'permalink', 'href']), baseUrl),
    photo_url: absUrl(firstImage(pick(o, ['image', 'images', 'photo', 'photos', 'thumbnail', 'primary_image', 'primaryimage', 'image_url', 'imageurl', 'thumbnail_url'])), baseUrl),
    explicit_condition: clean(pick(o, ['type', 'condition', 'itemcondition', 'new_used', 'newused', 'inventory_type'])),
  };
}

function walk(node, out, baseUrl, depth = 0) {
  if (depth > 40 || node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const x of node) walk(x, out, baseUrl, depth + 1);
    return;
  }
  const v = fromJsonObject(node, baseUrl);
  if (v) out.push(v);
  for (const k of Object.keys(node)) {
    const c = node[k];
    if (c && typeof c === 'object') walk(c, out, baseUrl, depth + 1);
  }
}

// Find the balanced JSON value that starts at index i ('{' or '[').
function balanced(s, i) {
  const open = s[i];
  const close = open === '{' ? '}' : ']';
  let d = 0, inStr = false, esc = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === open || (c === '{' || c === '[')) d++;
    else if (c === close || c === '}' || c === ']') {
      d--;
      if (d === 0) return s.slice(i, j + 1);
    }
  }
  return null;
}

function tryJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

const HAS_VIN_KEY = /vin|vehicleidentificationnumber/i;

function jsonCandidates(html) {
  const out = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = scriptRe.exec(html))) {
    const body = m[2].trim();
    if (!body || !HAS_VIN_KEY.test(body)) continue;
    const whole = tryJson(body);
    if (whole !== undefined) {
      out.push(whole);
      continue;
    }
    // window.__DATA__ = {...};  or  var inventory = [...];
    const re = /[=(:]\s*([{[])/g;
    let a;
    while ((a = re.exec(body))) {
      const chunk = balanced(body, a.index + a[0].length - 1);
      if (chunk && HAS_VIN_KEY.test(chunk)) {
        const v = tryJson(chunk);
        if (v !== undefined) out.push(v);
        re.lastIndex = a.index + a[0].length - 1 + (chunk ? chunk.length : 1);
      }
    }
  }
  // data-*='{...}' attributes (quoted either way, possibly entity-encoded)
  const attrRe = /\sdata-[a-z0-9_-]+\s*=\s*("([^"]*)"|'([^']*)')/gi;
  while ((m = attrRe.exec(html))) {
    const raw = decodeEntities(m[2] ?? m[3] ?? '').trim();
    if ((raw[0] === '{' || raw[0] === '[') && HAS_VIN_KEY.test(raw)) {
      const v = tryJson(raw);
      if (v !== undefined) out.push(v);
    }
  }
  return out;
}

// ------------------------------------------------------ strategy 3: card text
const LABEL_STOP = '(?=\\s*(?:\\n|\\||Int(?:erior)?\\.?\\b|Ext(?:erior)?\\.?\\b|Drive|Engine|Trans|Stock|VIN|Mileage|Miles|MPG|Model|Fuel|Body|$))';
const rx = {
  stock: /Stock\s*(?:#|No\.?|Number)?\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]{2,15})\b/i,
  mileage: /(?:Mileage|Odometer|Miles)\s*:?\s*([\d,]{1,9})\b|\b([\d,]{1,9})\s*(?:mi\.?|miles)\b/i,
  ext: new RegExp('Ext(?:erior)?\\.?\\s*(?:Color)?\\s*:\\s*([A-Za-z][^\\n|:]{1,48}?)' + LABEL_STOP, 'i'),
  int: new RegExp('Int(?:erior)?\\.?\\s*(?:Color)?\\s*:\\s*([A-Za-z][^\\n|:]{1,48}?)' + LABEL_STOP, 'i'),
  drive: /(?:Drive\s*train|Drivetrain|Drive\s*Type|Drive)\s*:?\s*([^\n|]{2,24})/i,
  status: /\b(In[\s-]Stock|In[\s-]Transit|Build[\s-]Phase|Sale[\s-]Pending)\b/i,
  location: /(?:Location|Located\s+at|Store|Dealer(?:ship)?)\s*:\s*([^\n|]{3,60})/i,
  title: /\b(?:New|Used|Certified(?:\s+Pre-Owned)?|Pre-Owned|CPO)?\s*((?:19|20)\d{2}\s+[A-Z][^\n]{2,80})/,
};

function priceFromText(t) {
  if (/please\s+call\s+for\s+price|call\s+for\s+price|contact\s+(?:us\s+)?for\s+price/i.test(t)) {
    const m = t.match(/please\s+call\s+for\s+price|call\s+for\s+price|contact\s+(?:us\s+)?for\s+price/i);
    const labeled = t.match(/(?:Sale|Internet|Selling|Our|Final|Your|Market|Special|Dealer)\s*Price\s*:?\s*\$\s*[\d,]{4,}/i);
    if (!labeled) return { price_text: m[0][0].toUpperCase() + m[0].slice(1), price_cents: null };
  }
  const all = [...t.matchAll(/([A-Za-z][A-Za-z .']{0,30})?\$\s*(\d{1,3}(?:,\d{3})+|\d{4,})/g)];
  if (!all.length) return { price_text: null, price_cents: null };
  const nonMsrp = all.filter((a) => !/msrp|retail|savings|save|discount|off|rebate|incentive|fee/i.test(a[1] || ''));
  const chosen = nonMsrp.find((a) => /price/i.test(a[1] || '')) || nonMsrp[nonMsrp.length - 1] || all[all.length - 1];
  return parsePrice(chosen[2]);
}

function fromCardText(chunkHtml, vin, baseUrl, excludedNames) {
  const t = toText(chunkHtml);
  const g = (r) => {
    const m = t.match(r);
    return m ? (m[1] ?? m[2] ?? '').trim() : null;
  };
  const titleLine = (() => {
    // Prefer a heading in the chunk, then any line that looks like "2025 Toyota Camry LE".
    const h = chunkHtml.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const fromH = h ? toText(h[1]) : '';
    if (/\b(?:19|20)\d{2}\b/.test(fromH)) return fromH.replace(/\n/g, ' ');
    const m = t.match(rx.title);
    return m ? m[1] : null;
  })();
  const tt = splitTitle(titleLine);

  // detail link: an href containing the VIN, else the first inventory-looking href
  let detail = null;
  const hrefs = [...chunkHtml.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((m) => decodeEntities(m[1]));
  detail = hrefs.find((h) => h.toUpperCase().includes(vin)) || hrefs.find((h) => /inventory|vehicle|detail/i.test(h)) || null;

  const img = [...chunkHtml.matchAll(/<img\b[^>]*?(?:data-src|data-lazy|src)\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)(?:\?[^"']*)?)["']/gi)]
    .map((m) => m[1])
    .find((u) => !/logo|badge|icon|spinner|placeholder|carfax|window-sticker/i.test(u));

  let location = g(rx.location);
  if (!location) {
    const hit = excludedNames.find((n) => t.toLowerCase().includes(n.toLowerCase()));
    if (hit) location = hit;
  }
  const mileage = (() => {
    const m = t.match(rx.mileage);
    if (!m) return null;
    return toInt(m[1] ?? m[2]);
  })();

  return {
    vin,
    stock: g(rx.stock),
    year: tt.year ?? null,
    make: tt.make ?? null,
    model: tt.model ?? null,
    trim: tt.trim ?? null,
    drivetrain: normalizeDrivetrain(g(rx.drive)) ?? normalizeDrivetrain((t.match(DRIVETRAIN_RE) || [])[0]),
    ext_color: clean(g(rx.ext)),
    int_color: clean(g(rx.int)),
    mileage,
    ...priceFromText(t),
    status: normalizeStatus(g(rx.status)),
    location: clean(location),
    detail_url: absUrl(detail, baseUrl),
    photo_url: absUrl(img, baseUrl),
    explicit_condition: (t.match(/\b(Certified Pre-Owned|Pre-Owned|Used|New)\b/) || [])[1] || null,
    // Feature badges/icons often carry their name only in title/alt/aria-label.
    features: (() => {
      const attrs = [...chunkHtml.matchAll(/\b(?:title|alt|aria-label|data-feature[\w-]*)\s*=\s*["']([^"']{3,80})["']/gi)].map((m) => m[1]).join(' | ');
      const f = featuresFrom(t + ' | ' + attrs + ' | ' + (g(rx.int) || ''));
      return f.length ? f : null;
    })(),
  };
}

function vinPositions(html) {
  const occ = new Map();
  let m;
  VIN_RE.lastIndex = 0;
  const upper = html.toUpperCase();
  while ((m = VIN_RE.exec(upper))) {
    if (!isValidVin(m[0])) continue;
    if (!occ.has(m[0])) occ.set(m[0], []);
    occ.get(m[0]).push(m.index);
  }
  return occ;
}

// Cards are repeated elements. Find the opening tag (tag name + class) that sits
// exactly once in front of every VIN's card, outermost first, and cut the page there.
// Falls back to windows between VIN mentions if no such wrapper exists.
function cardChunks(html) {
  const occ = vinPositions(html);
  const vins = [...occ.keys()];
  if (!vins.length) return [];
  const first = vins.map((v) => occ.get(v)[0]);
  const last = vins.map((v) => occ.get(v)[occ.get(v).length - 1]);

  const sigs = new Map();
  const tagRe = /<([a-z][a-z0-9]*)\b[^>]*?\bclass\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const sig = m[1].toLowerCase() + '.' + m[2].trim().replace(/\s+/g, ' ');
    if (!sigs.has(sig)) sigs.set(sig, []);
    sigs.get(sig).push(m.index);
  }
  let best = null;
  for (const [sig, pos] of sigs) {
    if (pos.length < vins.length) continue;
    const starts = [];
    let j = 0, ok = true;
    for (let k = 0; k < vins.length && ok; k++) {
      const lo = k > 0 ? last[k - 1] : -1;
      let pick = -1;
      while (j < pos.length && pos[j] <= first[k]) {
        if (pos[j] > lo) pick = pick < 0 ? pos[j] : pick; // the earliest one inside the gap = outermost
        j++;
      }
      if (pick < 0) ok = false;
      else starts.push(pick);
    }
    if (!ok) continue;
    const reach = starts.reduce((a, s, k) => a + (first[k] - s), 0);
    if (!best || reach > best.reach) best = { sig, starts, reach };
  }

  const chunks = [];
  for (let k = 0; k < vins.length; k++) {
    let start, end;
    if (best) {
      start = best.starts[k];
      end = k < vins.length - 1 ? best.starts[k + 1] : Math.min(html.length, last[k] + 8000);
    } else {
      start = Math.max(k > 0 ? last[k - 1] + 17 : 0, first[k] - 6000);
      end = k < vins.length - 1 ? first[k + 1] : Math.min(html.length, last[k] + 6000);
    }
    chunks.push({ vin: vins[k], html: html.slice(start, end) });
  }
  return chunks;
}

// ------------------------------------------------------------------- public
export function isBlockPage(status, html) {
  const head = (html || '').slice(0, 8000);
  if (/Attention Required!|Sorry, you have been blocked|cf-challenge|challenge-platform|Just a moment\.\.\.|Azure WAF|captcha-delivery|Access Denied|Request unsuccessful\. Incapsula/i.test(head)) return true;
  return status === 403;
}

const FIELDS = ['features', 'stock', 'year', 'make', 'model', 'trim', 'drivetrain', 'ext_color', 'int_color', 'mileage', 'price_text', 'price_cents', 'status', 'location', 'detail_url', 'photo_url', 'explicit_condition'];

export function parseListingPage(html, { pageUrl, pageParam = '_p', excludedLocations = [] } = {}) {
  const byVin = new Map();
  const merge = (v, source) => {
    const cur = byVin.get(v.vin) || { vin: v.vin, _sources: [] };
    for (const f of FIELDS) if ((cur[f] == null || cur[f] === '') && v[f] != null && v[f] !== '') cur[f] = v[f];
    if (!cur._sources.includes(source)) cur._sources.push(source);
    byVin.set(v.vin, cur);
  };

  const fromJson = [];
  for (const c of jsonCandidates(html)) walk(c, fromJson, pageUrl);
  for (const v of fromJson) merge(v, 'json');
  for (const c of cardChunks(html)) merge(fromCardText(c.html, c.vin, pageUrl, excludedLocations), 'card');

  const vehicles = [...byVin.values()].map((v) => {
    // Condition: the dealer's own detail link says it (/inventory/new-2027-… or
    // /used-… / /certified-…). Without one, a mileage value means used.
    const slug = (v.detail_url || '').match(/\/(new|used|certified(?:-used|-pre-owned)?|cpo|pre-owned)-(?:19|20)\d{2}-/i);
    const hasMiles = v.mileage != null && v.mileage > 0;
    const cpo = /certified|cpo/i.test(v.explicit_condition || '');
    if (slug) v.condition = /^new$/i.test(slug[1]) ? 'new' : /certified|cpo/i.test(slug[1]) || cpo ? 'certified' : 'used';
    else v.condition = hasMiles ? (cpo ? 'certified' : 'used') : 'new';
    // A new unit's "mileage" on a listing page is delivery miles or fine print; don't show it.
    if (v.condition === 'new' || !hasMiles) v.mileage = null;
    delete v.explicit_condition;
    return v;
  });

  // Pagination hints (used only as a cross-check; the crawl stops on its own).
  const pRe = new RegExp('[?&](?:amp;)?' + pageParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=(\\d+)', 'g');
  let lastPage = null;
  for (const m of html.matchAll(pRe)) lastPage = Math.max(lastPage || 0, +m[1]);
  const text = toText(html.slice(0, 400000));
  const tc = text.match(/\b(\d{1,3}(?:,\d{3})*|\d+)\s+(?:Vehicles|Results|Matches|Cars|Units)\b/i);
  const totalCount = tc ? parseInt(tc[1].replace(/,/g, ''), 10) : null;

  return { vehicles, lastPage, totalCount };
}
