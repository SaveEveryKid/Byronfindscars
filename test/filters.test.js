import { test } from 'node:test';
import assert from 'node:assert/strict';
import { derive, fromVpic, colorFamily, baseModel, featuresFrom, enrich } from '../src/enrich.js';
import { ingestCapture } from '../src/capture.js';
import { inventory } from '../src/api.js';
import { fakeD1, makeVin, testEnv } from './helpers.js';

test('body, drivetrain, fuel and third row from the dealer link and model', () => {
  const t = derive({ make: 'Toyota', model: 'Tundra i-FORCE MAX', detail_url: 'https://x/inventory/new-2027-toyota-tundra-i-force-max-tundra-limited-4-wheel-drive-limited-crewmax-5-5-5tfjc5db9vx158291/' });
  assert.deepEqual([t.model_base, t.body, t.drivetrain, t.fuel, t.third_row], ['Tundra', 'Truck', '4WD', 'Hybrid', 0]);
  const g = derive({ make: 'Toyota', model: 'Grand Highlander', detail_url: 'https://x/inventory/used-2024-toyota-grand-highlander-limited-fwd-4d-sport-utility-5tdaaaa54rs003222/' });
  assert.deepEqual([g.body, g.drivetrain, g.third_row, g.fuel], ['SUV', 'FWD', 1, 'Gas']);
  const c = derive({ make: 'Toyota', model: 'Toyota Crown Signia', detail_url: '' });
  assert.deepEqual([c.model_base, c.body], ['Crown Signia', 'SUV']);
  assert.equal(derive({ make: 'Toyota', model: 'Camry', detail_url: '/inventory/new-2027-toyota-camry-le-fwd-4d-sedan-x/' }).body, 'Car');
  assert.equal(derive({ make: 'Toyota', model: 'Sienna', detail_url: '' }).body, 'Van');
  assert.equal(derive({ make: 'Toyota', model: 'RAV4 Plug-in Hybrid' }).fuel, 'Plug-in hybrid');
  assert.equal(baseModel('Toyota', '4Runner i-FORCE MAX Hybrid'), '4Runner');
});

test('colors group into families; features read from text', () => {
  assert.equal(colorFamily('Supersonic Red w/Midnight Black Metallic Roof'), 'Red');
  assert.equal(colorFamily('Ice Cap'), 'White');
  assert.equal(colorFamily('Celestial Silver Metallic'), 'Silver');
  assert.equal(colorFamily('Underground'), 'Gray');
  assert.equal(colorFamily('Heritage Blue'), 'Blue');
  assert.deepEqual(featuresFrom('Black SofTex | Power Moonroof | JBL Audio | Heated Seats'), ['Leather seats', 'Sunroof / moonroof', 'Heated seats', 'Premium sound']);
});

test('VIN decoder fields become engine, transmission and seat rows', () => {
  const d = fromVpic({ DisplacementL: '2.4', EngineCylinders: '4', EngineConfiguration: 'In-Line', Turbo: 'Yes', FuelTypePrimary: 'Gasoline', ElectrificationLevel: 'Strong HEV (Hybrid Electric Vehicle)', TransmissionStyle: 'Automatic', SeatRows: '2', BodyClass: 'Pickup', DriveType: '4WD/4-Wheel Drive/4x4' });
  assert.deepEqual([d.engine, d.fuel, d.transmission, d.seat_rows, d.body, d.drivetrain], ['2.4L 4-cyl Turbo Hybrid', 'Hybrid', 'Automatic', 2, 'Truck', '4WD']);
  assert.equal(fromVpic({ DisplacementL: '3.4', EngineCylinders: '6', EngineConfiguration: 'V-Shaped', Turbo: 'Yes', FuelTypePrimary: 'Gasoline' }).engine, '3.4L V6 Turbo');
});

test('API filters by body, third row, price, feature, engine; counts per option; cheapest first', async () => {
  const db = fakeD1();
  const env = testEnv(db, { SOURCE_BASE_URL: 'https://www.singingrivertoyota.com' });
  const card = (i, model, slug, price, extra = '') => `<div class="vehicle-card"><a href="/inventory/${slug}-${makeVin(i).toLowerCase()}/"><h3>2026 Toyota ${model}</h3></a><span>VIN: ${makeVin(i)}</span><span>Stock #: S${i}</span><span>Price: $${price.toLocaleString('en-US')}</span><span>Exterior: Ice Cap</span>${extra}</div>`;
  const html = '<html><body>' + [
    card(1, 'Tacoma', 'new-2026-toyota-tacoma-sr5-4wd-4d-double-cab', 39000),
    card(2, 'Camry', 'new-2026-toyota-camry-le-fwd-4d-sedan', 29000, '<img alt="Heated Seats"><span>Black SofTex</span>'),
    card(3, 'Grand Highlander', 'new-2026-toyota-grand-highlander-xle-awd-4d-sport-utility', 52000, '<span>Power Moonroof</span>'),
    card(4, 'Sienna', 'new-2026-toyota-sienna-xle-fwd-4d-passenger-van', 45000),
    card(5, 'RAV4', 'new-2026-toyota-rav4-le-awd-4d-sport-utility', 31000),
  ].join('') + '</body></html>';
  const r = await ingestCapture(env, { url: 'https://www.singingrivertoyota.com/new-vehicles/', html });
  assert.equal(r.saved, 5);
  const vpic = async (url, init) => {
    const vins = decodeURIComponent(String(init.body).split('data=')[1]).split(';');
    return new Response(JSON.stringify({ Results: vins.map((v) => ({ VIN: v, DisplacementL: v === makeVin(3) ? '2.4' : '2.5', EngineCylinders: '4', Turbo: v === makeVin(3) ? 'Yes' : '', FuelTypePrimary: 'Gasoline', TransmissionStyle: 'Automatic' })) }));
  };
  const e = await enrich(env, { fetchImpl: vpic });
  assert.equal(e.decoded, 5);
  const api = async (qs) => (await inventory(new Request('https://x.test/api/inventory?' + qs), env)).json();

  const all = await api('');
  assert.deepEqual(all.items.map((v) => v.model_base), ['Camry', 'RAV4', 'Tacoma', 'Sienna', 'Grand Highlander'], 'cheapest first by default');
  assert.deepEqual(Object.fromEntries(all.facets.body.map((b) => [b.v, b.n])), { SUV: 2, Car: 1, Truck: 1, Van: 1 });
  assert.equal(all.facets.third_row, 2);
  assert.equal((await api('body=SUV')).total, 2);
  assert.equal((await api('body=SUV')).facets.body.length, 4, 'body counts ignore the body filter');
  assert.deepEqual((await api('third_row=1')).items.map((v) => v.model_base), ['Sienna', 'Grand Highlander']);
  assert.deepEqual((await api('max_price=35000')).items.map((v) => v.model_base), ['Camry', 'RAV4']);
  assert.deepEqual((await api('feature=Leather seats')).items.map((v) => v.model_base), ['Camry']);
  assert.deepEqual((await api('engine=2.4L 4-cyl Turbo')).items.map((v) => v.model_base), ['Grand Highlander']);
  assert.deepEqual((await api('drivetrain=AWD&body=SUV')).items.map((v) => v.model_base), ['RAV4', 'Grand Highlander']);
  assert.equal((await api('color=White')).total, 5);
  assert.equal((await api('sort=price_desc')).items[0].model_base, 'Grand Highlander');
});
