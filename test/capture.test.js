import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ingestCapture, expireUnseen, bookmarklet } from '../src/capture.js';
import { inventory } from '../src/api.js';
import { fakeD1, makeLot, listingPage, testEnv } from './helpers.js';

const URL1 = 'https://www.singingrivertoyota.com/new-vehicles/?_p=1';
const api = async (env) => (await inventory(new Request('https://x.test/api/inventory?include_hidden=1&per_page=100'), env)).json();

test('a captured page saves its cars and skips other stores', async () => {
  const db = fakeD1();
  const env = testEnv(db, { SOURCE_BASE_URL: 'https://www.singingrivertoyota.com' });
  const lot = makeLot(40, 8);
  const r = await ingestCapture(env, { url: URL1, html: listingPage(lot.slice(0, 20), { page: 1, pages: 2, total: 40 }) });
  assert.equal(r.ok, true);
  const georgia = lot.slice(0, 20).filter((v) => /Rayman/.test(v.location || '')).length;
  assert.equal(r.saved, 20 - georgia);
  assert.equal(r.excluded, georgia);
  const r2 = await ingestCapture(env, { url: URL1.replace('=1', '=2'), html: listingPage(lot.slice(20), { page: 2, pages: 2, total: 40 }) });
  assert.equal(r2.ok, true);
  assert.equal((await api(env)).total, 32);
});

test('pages from other sites are refused, unreadable pages are kept for repair', async () => {
  const db = fakeD1();
  const env = testEnv(db, { SOURCE_BASE_URL: 'https://www.singingrivertoyota.com' });
  const r = await ingestCapture(env, { url: 'https://www.example.com/new-vehicles/', html: '<html>' + 'x'.repeat(500) + '</html>' });
  assert.equal(r.ok, false);
  const r2 = await ingestCapture(env, { url: URL1, html: '<html><body>' + 'nothing here '.repeat(50) + '</body></html>' });
  assert.equal(r2.ok, false);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM raw_pages').get().n, 1);
});

test('cars not seen for CAPTURE_KEEP_DAYS come off', async () => {
  const db = fakeD1();
  const env = testEnv(db, { SOURCE_BASE_URL: 'https://www.singingrivertoyota.com' });
  const lot = makeLot(20, 0);
  const t0 = new Date();
  await ingestCapture(env, { url: URL1, html: listingPage(lot.slice(0, 10), { page: 1, pages: 1, total: 10 }) }, { now: () => t0 });
  const t3 = new Date(+t0 + 3 * 86400000);
  await ingestCapture(env, { url: URL1, html: listingPage(lot.slice(0, 5), { page: 1, pages: 1, total: 5 }) }, { now: () => t3 });
  assert.equal(await expireUnseen(env, { now: () => t3 }), 0);
  const t6 = new Date(+t0 + 6 * 86400000);
  assert.equal(await expireUnseen(env, { now: () => t6 }), 5);
});

test('the bookmark is valid JavaScript and carries the key', () => {
  const env = testEnv(fakeD1(), { CAPTURE_KEY: 'cap123', SOURCE_BASE_URL: 'https://www.singingrivertoyota.com' });
  const href = bookmarklet(env, 'cap123');
  assert.ok(href.startsWith('javascript:'));
  const code = decodeURIComponent(href.slice('javascript:'.length));
  assert.doesNotThrow(() => new Function(code));
  assert.match(code, /cap123/);
  assert.match(code, /singingrivertoyota\.com/);
});

test('condition comes from the dealer link, and new cars carry no mileage', async () => {
  const { parseListingPage } = await import('../src/parse.js');
  const { makeVin } = await import('./helpers.js');
  const vin = makeVin(77), vin2 = makeVin(78);
  const card = (v, slug, miles) => `<div class="vehicle-card"><a href="/inventory/${slug}-2027-toyota-tundra-limited-${v.toLowerCase()}/">2027 Toyota Tundra Limited</a><span>VIN: ${v}</span><span>Mileage: ${miles}</span><span>Price: $61,000</span></div>`;
  const html = `<html><body>${card(vin, 'new', '10,000')}${card(vin2, 'used', '31,200')}</body></html>`;
  const r = parseListingPage(html, { pageUrl: 'https://www.singingrivertoyota.com/new-vehicles/' });
  const a = r.vehicles.find((v) => v.vin === vin), b = r.vehicles.find((v) => v.vin === vin2);
  assert.equal(a.condition, 'new');
  assert.equal(a.mileage, null);
  assert.equal(b.condition, 'used');
  assert.equal(b.mileage, 31200);
});
