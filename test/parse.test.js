import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseListingPage, isValidVin, isBlockPage, splitTitle, parsePrice } from '../src/parse.js';
import { makeLot, listingPage, makeVin } from './helpers.js';

test('VIN check digit filters look-alikes', () => {
  assert.equal(isValidVin(makeVin(1)), true);
  assert.equal(isValidVin('ABCDEFGHJKLMNPRST'), false);
  assert.equal(isValidVin('12345678901234567'), false);
});

test('title splitting handles multi-word models', () => {
  assert.deepEqual(splitTitle('New 2026 Toyota Grand Highlander XLE'), { year: 2026, make: 'Toyota', model: 'Grand Highlander', trim: 'XLE' });
  assert.deepEqual(splitTitle('2026 Toyota Camry LE'), { year: 2026, make: 'Toyota', model: 'Camry', trim: 'LE' });
});

test('price text is kept when it is not a number', () => {
  assert.deepEqual(parsePrice('Please call for price'), { price_text: 'Please call for price', price_cents: null });
  assert.deepEqual(parsePrice('$34,567'), { price_text: '$34,567', price_cents: 3456700 });
});

test('card-style listing page: every field', () => {
  const lot = makeLot(40, 8);
  const html = listingPage(lot.slice(0, 20), { page: 1, pages: 2, total: 40 });
  const { vehicles, lastPage, totalCount } = parseListingPage(html, { pageUrl: 'https://dealer.test/new-vehicles/?_p=1', excludedLocations: ['Steve Rayman Chevrolet'] });
  assert.equal(vehicles.length, 20);
  assert.equal(lastPage, 2);
  assert.equal(totalCount, 40);
  const byVin = new Map(vehicles.map((v) => [v.vin, v]));
  for (const src of lot.slice(0, 20)) {
    const v = byVin.get(src.vin);
    assert.ok(v, 'missing ' + src.vin);
    assert.equal(v.stock, src.stock);
    assert.equal(v.year, src.year);
    assert.equal(v.make, src.make);
    assert.equal(v.trim, src.trim);
    assert.equal(v.drivetrain, src.drivetrain);
    assert.equal(v.ext_color, src.ext);
    assert.equal(v.int_color, src.int);
    assert.equal(v.status, src.status);
    assert.equal(v.location, src.location);
    assert.equal(v.mileage, src.mileage);
    assert.equal(v.condition, src.mileage ? 'used' : 'new');
    if (typeof src.price === 'number') assert.equal(v.price_cents, src.price * 100, 'selling price, not MSRP');
    else assert.equal(v.price_text, 'Please call for price');
    assert.match(v.detail_url, new RegExp('^https://dealer.test/inventory/.*' + src.vin.toLowerCase()));
    assert.match(v.photo_url, /di-uploads-pod37\.dealerinspire\.com\/.*-1\.jpg$/);
  }
});

test('JSON embedded in the page (JSON-LD and app state)', () => {
  const vin = makeVin(77);
  const vin2 = makeVin(78);
  const html = `<html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: [{ '@type': 'Car', vehicleIdentificationNumber: vin, name: '2026 Toyota Tacoma TRD Sport', sku: 'T9001', color: 'Wind Chill Pearl', vehicleInteriorColor: 'Black', driveWheelConfiguration: '4WD', offers: { price: 41234, availability: 'https://schema.org/InStock' }, url: '/inventory/new-2026-toyota-tacoma/' }],
  })}</script>
  <script>window.__INVENTORY__ = {"results":[{"vin":"${vin2}","stock":"U77","year":2022,"make":"Honda","model":"Accord","trim":"EX","mileage":"33,100","price":"Please call for price","status":"In Transit","location":"Singing River Honda","exterior_color":"Platinum White"}]};</script></head><body></body></html>`;
  const { vehicles } = parseListingPage(html, { pageUrl: 'https://dealer.test/new-vehicles/?_p=1' });
  const a = vehicles.find((v) => v.vin === vin);
  const b = vehicles.find((v) => v.vin === vin2);
  assert.equal(a.model, 'Tacoma');
  assert.equal(a.price_cents, 4123400);
  assert.equal(a.drivetrain, '4WD');
  assert.equal(a.status, 'In Stock');
  assert.equal(a.condition, 'new');
  assert.equal(b.condition, 'used');
  assert.equal(b.mileage, 33100);
  assert.equal(b.price_text, 'Please call for price');
  assert.equal(b.status, 'In Transit');
  assert.equal(b.location, 'Singing River Honda');
});

test('block pages are recognized', () => {
  assert.equal(isBlockPage(403, ''), true);
  assert.equal(isBlockPage(200, '<title>Attention Required! | Cloudflare</title>'), true);
  assert.equal(isBlockPage(200, '<html>inventory</html>'), false);
});
