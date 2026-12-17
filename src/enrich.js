// Turns what was captured into the things shoppers filter on:
// body style, third row, drivetrain, engine, gas/hybrid, color family, base model.
//   derive(v)        — from the model name and the dealer's own detail link (no network)
//   fromVpic(r)      — from NHTSA's free VIN decoder (vpic.nhtsa.dot.gov), a public US government service
//   enrich(env)      — applies both to stored units; run after a capture and on the cron

const ENGINE_URL = 'https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVINValuesBatch/';

// --------------------------------------------------------------- body style
const BODY_BY_MODEL = [
  [/^(tacoma|tundra|f-?150|f-?250|f-?350|super duty|silverado|sierra|ram|1500|2500|3500|gladiator|ranger|frontier|titan|colorado|canyon|maverick|ridgeline|santa cruz)\b/i, 'Truck'],
  [/^(sienna|odyssey|pacifica|carnival|grand caravan|transit|promaster|express)\b/i, 'Van'],
  [/^(rav4|highlander|grand highlander|4runner|sequoia|land cruiser|corolla cross|crown signia|bz|bz4x|c-hr|venza|equinox|traverse|tahoe|suburban|trailblazer|trax|blazer|explorer|expedition|escape|edge|bronco|santa fe|palisade|tucson|kona|sportage|sorento|telluride|soul|seltos|pilot|cr-v|hr-v|passport|durango|journey|grand cherokee|cherokee|compass|wrangler|renegade|wagoneer|rx|gx|nx|lx|ux|tx|rdx|mdx|encore|envision|enclave|aviator|nautilus|corsair|navigator|xt4|xt5|xt6|escalade|cx-?\d+|rogue|murano|pathfinder|armada|kicks|outback|forester|ascent|crosstrek|atlas|tiguan|taos|x\d|q\d|gla|glb|glc|gle|gls|macan|cayenne|model y|model x)\b/i, 'SUV'],
  [/./, 'Car'],
];
const bodyFromModel = (model) => (model ? BODY_BY_MODEL.find(([re]) => re.test(model))[1] : null);
const bodyFromSlug = (u) => {
  const s = (u || '').toLowerCase();
  if (/crew-?max|crew-cab|double-cab|access-cab|regular-cab|extended-cab|quad-cab|supercrew|supercab|pickup/.test(s)) return 'Truck';
  if (/minivan|passenger-van|cargo-van/.test(s)) return 'Van';
  if (/sport-utility|suv/.test(s)) return 'SUV';
  if (/sedan|coupe|hatchback|convertible|wagon/.test(s)) return 'Car';
  return null;
};
const bodyFromVpic = (bodyClass) => {
  const b = (bodyClass || '').toLowerCase();
  if (!b) return null;
  if (/pickup/.test(b)) return 'Truck';
  if (/van|minivan/.test(b)) return 'Van';
  if (/sport utility|suv|crossover|cuv|mpv/.test(b)) return 'SUV';
  if (/sedan|coupe|hatchback|convertible|wagon|liftback|fastback/.test(b)) return 'Car';
  return null;
};

// --------------------------------------------------------------- third row
// Only models that come with three rows in every trim; anything else needs the VIN decoder to say so.
const THREE_ROW = /^(highlander|grand highlander|sequoia|sienna|tahoe|suburban|traverse|expedition|explorer|pilot|odyssey|pacifica|carnival|palisade|telluride|durango|pathfinder|armada|atlas|ascent|cx-90|mdx|aviator|navigator|escalade|yukon|enclave|wagoneer|grand wagoneer|tx)\b/i;

// --------------------------------------------------------------- base model + fuel
const POWERTRAIN_WORDS = /\s+(i-?force max(\s+hybrid)?|plug-in hybrid|hybrid|prime|phev|electric)\b/gi;
export function baseModel(make, model) {
  if (!model) return null;
  let m = model.trim();
  if (make && m.toLowerCase().startsWith(make.toLowerCase() + ' ')) m = m.slice(make.length + 1);
  m = m.replace(POWERTRAIN_WORDS, '').replace(/\s+woodland$/i, '').trim();
  if (/^bz/i.test(m)) m = 'bZ';
  return m || model;
}
const fuelFromText = (s) => {
  const t = (s || '').toLowerCase();
  if (/plug-?in|phev|prime\b/.test(t)) return 'Plug-in hybrid';
  if (/hybrid|i-?force max|hev\b/.test(t)) return 'Hybrid';
  if (/\bbz\b|bz4x|electric|\bev\b/.test(t)) return 'Electric';
  if (/diesel/.test(t)) return 'Diesel';
  return null;
};

// --------------------------------------------------------------- drivetrain
const VALID_DRIVE = new Set(['AWD', '4WD', 'FWD', 'RWD']);
const driveFromSlug = (u) => {
  const s = (u || '').toLowerCase();
  if (/(^|-)(4wd|4x4|4-wheel-drive|four-wheel-drive)(-|\/|$)/.test(s)) return '4WD';
  if (/(^|-)(awd|all-wheel-drive)(-|\/|$)/.test(s)) return 'AWD';
  if (/(^|-)(fwd|front-wheel-drive)(-|\/|$)/.test(s)) return 'FWD';
  if (/(^|-)(rwd|rear-wheel-drive|4x2|2wd)(-|\/|$)/.test(s)) return 'RWD';
  return null;
};
const driveFromVpic = (d) => {
  const t = (d || '').toLowerCase();
  if (!t) return null;
  if (/4wd|4x4|4-wheel|four/.test(t)) return '4WD';
  if (/awd|all-wheel|all wheel/.test(t)) return 'AWD';
  if (/fwd|front/.test(t)) return 'FWD';
  if (/rwd|rear|4x2|2wd/.test(t)) return 'RWD';
  return null;
};

// --------------------------------------------------------------- color family
const COLOR_WORDS = [
  ['Black', /black|ebony|onyx|midnight|obsidian|jet|raven|shadow|night|eclipse|carbon|panther|crystal black/],
  ['White', /white|ice cap|pearl white|wind chill|snow|glacier|blizzard|oxford|frost|alabaster|bright white|summit white|ivory|platinum white|eminent white/],
  ['Silver', /silver|celestial|sterling|steel|platinum|quicksilver|lunar|metal|chrome|iconic silver|classic silver/],
  ['Gray', /gr[ae]y|magnetic|underground|cement|graphite|charcoal|gunmetal|smoke|slate|storm|granite|ash|asphalt|meteor|destroyer|cutting edge|stone/],
  ['Red', /red|ruby|supersonic|barcelona|crimson|cherry|burgundy|maroon|cayenne|flare|delmonico|rioja|garnet/],
  ['Blue', /blue|navy|ocean|sky|cobalt|azure|cavalry|heritage|blueprint|nautical|lapis|sapphire|voodoo|crush|reservoir|cyan/],
  ['Green', /green|army|lunar rock|jungle|mint|emerald|olive|forest|juniper|moss|cypress|sage|terra/],
  ['Brown', /brown|bronze|oxide|copper|mocha|espresso|kahlua|tan|sand|beige|desert|mudbath|caviar|saddle|bronze oxide|nutmeg|smoked mesquite/],
  ['Gold', /gold|champagne|yellow|solar|lime/],
  ['Orange', /orange|inferno|sunset|amber|copper orange/],
  ['Purple', /purple|violet|plum/],
];
export function colorFamily(s) {
  const t = (s || '').toLowerCase();
  if (!t) return null;
  // Two-tone names ("Supersonic Red w/Midnight Black Roof") go by the body color, the first one named.
  const first = t.split(/\s+w\/|\s+with\s+|\//)[0];
  for (const [name, re] of COLOR_WORDS) if (re.test(first)) return name;
  for (const [name, re] of COLOR_WORDS) if (re.test(t)) return name;
  return 'Other';
}

// --------------------------------------------------------------- features
// Read from a listing card's text when the dealer shows them.
const FEATURES = [
  ['Leather seats', /\bleather(?!ette)|softex|sof-?tex/i],
  ['Sunroof / moonroof', /sun ?roof|moon ?roof|panoramic (glass )?roof/i],
  ['Heated seats', /heated (front )?seats?/i],
  ['Ventilated seats', /ventilated|cooled seats?/i],
  ['Navigation', /navigation|\bnav\b/i],
  ['Apple CarPlay / Android Auto', /carplay|android auto/i],
  ['Backup camera', /back-?up camera|rear(view)? camera|rear vision/i],
  ['360° camera', /360|panoramic view monitor|surround view|bird'?s[- ]eye/i],
  ['Blind spot monitor', /blind[- ]spot/i],
  ['Adaptive cruise', /adaptive cruise|dynamic radar cruise|full-speed range/i],
  ['Remote start', /remote (engine )?start/i],
  ['Towing package', /tow(ing)? (package|pkg|hitch)|trailer hitch/i],
  ['Premium sound', /jbl|bose|harman|premium (audio|sound)|mark levinson/i],
  ['Wireless charging', /wireless charg|qi[- ]compatible/i],
  ['Power liftgate', /power (liftgate|rear door|tailgate)|hands-free (liftgate|tailgate)/i],
  ['Running boards', /running boards?|side steps?/i],
  ['Bed liner', /bed ?liner/i],
];
export function featuresFrom(text) {
  const t = String(text || '');
  return FEATURES.filter(([, re]) => re.test(t)).map(([name]) => name);
}

// --------------------------------------------------------------- engine from the VIN decoder
export function fromVpic(r) {
  if (!r) return {};
  const disp = parseFloat(r.DisplacementL);
  const cyl = parseInt(r.EngineCylinders, 10);
  const vshape = /v-shaped/i.test(r.EngineConfiguration || '');
  const turbo = /yes|turbo/i.test(r.Turbo || '') || /turbo/i.test(r.EngineModel || '');
  const elec = `${r.ElectrificationLevel || ''} ${r.FuelTypeSecondary || ''} ${r.FuelTypePrimary || ''}`;
  let fuel = null;
  if (/bev|battery electric/i.test(r.ElectrificationLevel || '') || /^electric$/i.test(r.FuelTypePrimary || '')) fuel = 'Electric';
  else if (/phev|plug-in/i.test(elec)) fuel = 'Plug-in hybrid';
  else if (/hev|hybrid|electric/i.test(elec)) fuel = 'Hybrid';
  else if (/diesel/i.test(r.FuelTypePrimary || '')) fuel = 'Diesel';
  else if (/gasoline|flexible/i.test(r.FuelTypePrimary || '')) fuel = 'Gas';
  let engine = null;
  if (fuel === 'Electric') engine = 'Electric motor';
  else if (Number.isFinite(cyl) && cyl > 0) {
    engine = (Number.isFinite(disp) && disp > 0 ? disp.toFixed(1) + 'L ' : '') + (vshape && cyl >= 6 ? 'V' + cyl : cyl + '-cyl') + (turbo ? ' Turbo' : '');
    if (fuel === 'Hybrid' || fuel === 'Plug-in hybrid') engine += ' ' + (fuel === 'Hybrid' ? 'Hybrid' : 'Plug-in Hybrid');
  }
  const ts = (r.TransmissionStyle || '').toLowerCase();
  const transmission = /cvt|continuously/.test(ts) ? 'CVT' : /manual/.test(ts) ? 'Manual' : /automatic|dual-clutch|dct|automated/.test(ts) ? 'Automatic' : null;
  const rows = parseInt(r.SeatRows, 10);
  return {
    engine,
    cylinders: Number.isFinite(cyl) && cyl > 0 ? cyl : null,
    fuel,
    transmission,
    seat_rows: Number.isFinite(rows) && rows > 0 ? rows : null,
    body: bodyFromVpic(r.BodyClass),
    drivetrain: driveFromVpic(r.DriveType),
  };
}

// --------------------------------------------------------------- combine
export function derive(v, decoded = {}) {
  const model_base = baseModel(v.make, v.model);
  const body = bodyFromSlug(v.detail_url) || (model_base ? bodyFromModel(model_base) : null) || decoded.body || null;
  const drive = VALID_DRIVE.has((v.drivetrain || '').toUpperCase()) ? v.drivetrain.toUpperCase() : null;
  const drivetrain = driveFromSlug(v.detail_url) || drive || decoded.drivetrain || null;
  const fuel = fuelFromText(`${v.model || ''} ${v.trim || ''} ${v.detail_url || ''}`) || decoded.fuel || 'Gas';
  const seat_rows = decoded.seat_rows ?? v.seat_rows ?? null;
  const third_row = seat_rows != null ? (seat_rows >= 3 ? 1 : 0) : model_base && THREE_ROW.test(model_base) ? 1 : 0;
  return { model_base, body, drivetrain, fuel, third_row, color_family: colorFamily(v.ext_color) };
}

async function decodeBatch(vins, fetchImpl) {
  const res = await fetchImpl(ENGINE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'ByronFindsCars/1.0 (+https://byronfindscars.com/)' },
    body: 'format=json&data=' + encodeURIComponent(vins.join(';')),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error('VIN decoder HTTP ' + res.status);
  const j = await res.json();
  const out = new Map();
  for (const r of j.Results || []) if (r.VIN) out.set(String(r.VIN).toUpperCase(), r);
  return out;
}

// Decodes units not yet decoded (up to `limit` per run), then recomputes every
// derived field for all active units. Safe to run as often as you like.
export async function enrich(env, { fetchImpl = fetch, limit = 250, now = () => new Date() } = {}) {
  const db = env.DB;
  const result = { decoded: 0, updated: 0, decodeError: null };
  const { results: pending } = await db.prepare('SELECT vin FROM vehicles WHERE active = 1 AND decoded_at IS NULL LIMIT ?').bind(limit).all();
  const vins = (pending || []).map((r) => r.vin);
  for (let i = 0; i < vins.length; i += 50) {
    let got;
    try { got = await decodeBatch(vins.slice(i, i + 50), fetchImpl); }
    catch (e) { result.decodeError = String(e.message || e); break; }
    const stmts = [];
    for (const vin of vins.slice(i, i + 50)) {
      const d = fromVpic(got.get(vin));
      stmts.push(db.prepare('UPDATE vehicles SET engine = ?, cylinders = ?, transmission = ?, seat_rows = ?, vin_body = ?, vin_drivetrain = ?, vin_fuel = ?, decoded_at = ? WHERE vin = ?')
        .bind(d.engine ?? null, d.cylinders ?? null, d.transmission ?? null, d.seat_rows ?? null, d.body ?? null, d.drivetrain ?? null, d.fuel ?? null, now().toISOString(), vin));
    }
    await db.batch(stmts);
    result.decoded += stmts.length;
  }

  const { results: rows } = await db.prepare('SELECT vin, make, model, trim, detail_url, drivetrain, ext_color, seat_rows, vin_body, vin_drivetrain, vin_fuel FROM vehicles WHERE active = 1').all();
  const stmts = (rows || []).map((v) => {
    const d = derive(v, { body: v.vin_body, drivetrain: v.vin_drivetrain, fuel: v.vin_fuel, seat_rows: v.seat_rows });
    return db.prepare('UPDATE vehicles SET model_base = ?, body = ?, drivetrain = ?, fuel = ?, third_row = ?, color_family = ? WHERE vin = ?')
      .bind(d.model_base, d.body, d.drivetrain, d.fuel, d.third_row, d.color_family, v.vin);
  });
  for (let i = 0; i < stmts.length; i += 80) await db.batch(stmts.slice(i, i + 80));
  result.updated = stmts.length;
  return result;
}
