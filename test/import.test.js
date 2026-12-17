import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importInventory, parseInventoryFile } from '../src/importer.js';
import { inventory } from '../src/api.js';
import { fakeD1, makeVin, testEnv } from './helpers.js';

const csv = (rows) => ['VIN,Stock #,Year,Make,Model,Trim,Exterior Color,Odometer,Internet Price,MSRP,Status,Location,Image URLs,New/Used',
  ...rows.map((r) => r.map((c) => (/[,"]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(','))].join('\r\n');
const row = (i, extra = {}) => {
  const r = { vin: makeVin(i), stock: 'T' + i, year: 2026, make: 'Toyota', model: 'Tacoma', trim: 'TRD Off-Road', color: 'Black', miles: 5, price: '$48,210', msrp: '', status: 'In Stock', loc: 'Singing River Toyota', img: `https://img.test/${i}.jpg|https://img.test/${i}b.jpg`, cond: 'New', ...extra };
  return [r.vin, r.stock, r.year, r.make, r.model, r.trim, r.color, r.miles, r.price, r.msrp, r.status, r.loc, r.img, r.cond];
};

test('parses a typical dealer export: aliases, quotes, CRLF, exclusion, condition', () => {
  const text = csv([row(1), row(2, { trim: 'Limited, Hybrid', price: '', msrp: '52,000', status: 'In Transit' }), row(3, { loc: 'Steve Rayman Chevrolet' }), row(4, { miles: 31000, cond: 'Used' }), ['BADVIN', 'x']]);
  const r = parseInventoryFile(text, { excludedLocations: ['Steve Rayman Chevrolet'] });
  assert.equal(r.vehicles.length, 3);
  assert.equal(r.excluded, 1);
  assert.equal(r.problems.length, 1);
  const [a, b, c] = r.vehicles;
  assert.equal(a.price_text, '$48,210');
  assert.equal(a.photo_url, 'https://img.test/1.jpg');
  assert.equal(a.condition, 'new');
  assert.equal(b.trim, 'Limited, Hybrid');
  assert.equal(b.price_text, '$52,000');
  assert.equal(b.status, 'In Transit');
  assert.equal(c.condition, 'used');
});

test('tab-separated and JSON files work too', () => {
  const tsv = 'VIN\tYear\tMake\tModel\tPrice\n' + makeVin(9) + '\t2026\tToyota\tRAV4\t36999\n';
  assert.equal(parseInventoryFile(tsv).vehicles[0].price_text, '$36,999');
  const json = JSON.stringify({ vehicles: [{ vin: makeVin(10), year: 2026, make: 'Toyota', model: 'Camry', images: ['https://img.test/c.jpg'] }] });
  const v = parseInventoryFile(json).vehicles[0];
  assert.equal(v.model, 'Camry');
  assert.equal(v.photo_url, 'https://img.test/c.jpg');
  assert.equal(v.price_text, 'Please call for price');
});

test('upload replaces the lot, API serves it, sold units come off', async () => {
  const db = fakeD1();
  const env = testEnv(db);
  let r = await importInventory(env, csv([1, 2, 3, 4, 5].map((i) => row(i))));
  assert.equal(r.status, 'ok');
  assert.equal(r.added, 5);
  let api = await (await inventory(new Request('https://x.test/api/inventory'), env)).json();
  assert.equal(api.total, 5);
  assert.equal(api.stale, false);

  r = await importInventory(env, csv([1, 2, 3, 6].map((i) => row(i))));
  assert.equal(r.added, 1);
  assert.equal(r.removed, 2);
  api = await (await inventory(new Request('https://x.test/api/inventory'), env)).json();
  assert.equal(api.total, 4);
});

test('a file with no usable VINs changes nothing', async () => {
  const db = fakeD1();
  const env = testEnv(db);
  await importInventory(env, csv([1, 2].map((i) => row(i))));
  const r = await importInventory(env, 'Stock,Model\nT1,Tacoma\n');
  assert.equal(r.status, 'failed_import');
  const api = await (await inventory(new Request('https://x.test/api/inventory'), env)).json();
  assert.equal(api.total, 2);
});
