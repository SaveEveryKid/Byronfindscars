import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, getState } from '../src/sync.js';
import { inventory } from '../src/api.js';
import { enrich } from '../src/enrich.js';
import { fakeD1, fakeDealer, makeLot, testEnv, withHooks } from './helpers.js';

// A clock we control, and a sleep that only records what it was asked to wait.
function harness({ lot = makeLot(), perPage = 20, withPager = true } = {}) {
  const db = fakeD1();
  const dealer = fakeDealer({ lot, perPage, withPager });
  const hooks = [];
  const sleeps = [];
  let t = Date.now();
  const clock = {
    now: () => new Date(t),
    advance: (min) => (t += min * 60000),
  };
  const run = (extra = {}) =>
    runSync(testEnv(db), { fetchImpl: withHooks(dealer.fetchImpl, hooks), sleep: async (ms) => sleeps.push(ms), now: clock.now, ...extra });
  const api = async (qs = '') => (await inventory(new Request('https://x.test/api/inventory?' + qs), testEnv(db))).json();
  const count = (sql = 'SELECT COUNT(*) AS n FROM vehicles WHERE active = 1') => db.raw.prepare(sql).get().n;
  return { db, dealer, hooks, sleeps, clock, run, api, count };
}

test('full 574-unit cycle: sequential, polite, Georgia rows dropped', async () => {
  const h = harness();
  const r = await h.run();
  assert.equal(r.status, 'ok');
  assert.equal(r.pagesOk, 29);
  assert.equal(r.rowsParsed, 574);
  const ga = h.dealer.st.lot.filter((v) => v.location.startsWith('Steve Rayman')).length;
  assert.equal(ga, 115);
  assert.equal(r.rowsExcluded, 115);
  assert.equal(h.count(), 459);
  assert.equal(h.count("SELECT COUNT(*) AS n FROM vehicles WHERE location LIKE '%Steve Rayman%'"), 0);
  // one request at a time, 1.5 s apart, robots.txt + 29 pages, and no page 30
  assert.equal(h.dealer.st.maxInFlight, 1);
  assert.equal(h.dealer.st.requests.length, 30);
  assert.equal(h.sleeps.filter((ms) => ms === 1500).length, 28);
  assert.ok(h.dealer.st.requests.every((q) => !/search=/.test(q.url)));
  const ua = h.dealer.st.requests[1].headers['User-Agent'];
  assert.match(ua, /^ByronFindsCarsInventorySync\//);
  // run log
  const run = h.db.raw.prepare('SELECT * FROM runs ORDER BY id DESC').get();
  assert.equal(run.status, 'ok');
  assert.equal(run.pages_ok, 29);
  assert.deepEqual(JSON.parse(run.http_statuses), { 'robots:200': 1, 200: 29 });
});

test('no pager on the page: stops when the site repeats its last page', async () => {
  const h = harness({ withPager: false });
  const r = await h.run();
  assert.equal(r.status, 'ok');
  assert.equal(r.pagesOk, 29);
  assert.equal(h.count(), 459);
});

test('sold units: soft-deleted next cycle, hard-deleted after 24 h', async () => {
  const h = harness();
  await h.run();
  const sold = h.dealer.st.lot.filter((v) => !v.location.startsWith('Steve')).slice(0, 7).map((v) => v.vin);
  h.dealer.st.lot = h.dealer.st.lot.filter((v) => !sold.includes(v.vin));
  h.clock.advance(30);
  const r = await h.run();
  assert.equal(r.removed, 7);
  assert.equal(h.count(), 452);
  assert.equal(h.count('SELECT COUNT(*) AS n FROM vehicles WHERE active = 0'), 7);
  h.clock.advance(25 * 60);
  await h.run();
  assert.equal(h.count('SELECT COUNT(*) AS n FROM vehicles WHERE active = 0'), 0);
  assert.equal(h.count('SELECT COUNT(*) AS n FROM vehicles'), 452);
});

test('network dies mid-cycle: previous snapshot is still served', async () => {
  const h = harness();
  await h.run();
  h.dealer.st.failAfterPage = 12;
  h.clock.advance(30);
  const r = await h.run();
  assert.equal(r.status, 'failed_http');
  assert.deepEqual(h.sleeps.slice(-3), [2000, 8000, 30000]);
  assert.equal(h.count(), 459, 'nothing removed on a partial pull');
  const api = await h.api();
  assert.equal(api.total, 459 - api.facets.statuses.find((s) => s.status === 'Build Phase').n);
  assert.ok(api.items.length > 0);
});

test('two failed cycles: alert, cadence widens to 60 min; recovery resets it', async () => {
  const h = harness();
  await h.run();
  h.dealer.st.mode = 'down';
  h.clock.advance(30);
  await h.run();
  h.clock.advance(30);
  await h.run();
  let st = await getState(h.db);
  assert.equal(st.consecutive_failures, '2');
  assert.equal(st.cadence_minutes, '60');
  assert.ok(h.hooks.some((x) => /consecutive_failures/.test(x.text)));
  // 30 minutes later the cron tick is skipped (60-minute cadence)
  h.clock.advance(30);
  const skipped = await h.run();
  assert.match(skipped.skipped, /cadence is 60/);
  // the site comes back
  h.dealer.st.mode = 'ok';
  h.clock.advance(30);
  const ok = await h.run();
  assert.equal(ok.status, 'ok');
  st = await getState(h.db);
  assert.equal(st.cadence_minutes, '30');
  assert.ok(h.hooks.some((x) => /recovered/.test(x.text)));
  assert.equal(h.count(), 459);
});

test('parser broken by a redesign: 0 rows is an alert, not an empty lot', async () => {
  const h = harness();
  await h.run();
  h.dealer.st.redesign = true;
  h.clock.advance(30);
  const r = await h.run();
  assert.equal(r.status, 'failed_zero_rows');
  assert.equal(h.count(), 459, 'snapshot kept');
  assert.ok(h.hooks.some((x) => /parser_broken/.test(x.text)));
  const raw = h.db.raw.prepare('SELECT * FROM raw_pages ORDER BY id DESC').get();
  assert.equal(raw.page, 1);
  assert.match(raw.html, /srp-tile/);
});

test('a 25% drop in parsed rows: alert, removals held', async () => {
  const h = harness();
  await h.run();
  h.dealer.st.lot = h.dealer.st.lot.slice(0, 300);
  h.clock.advance(30);
  const r = await h.run();
  assert.equal(r.status, 'ok_removals_held');
  assert.equal(r.removed, 0);
  assert.ok(h.hooks.some((x) => /row_count_drop/.test(x.text)));
});

test('blocked (403): stops at once, no retries, cools down', async () => {
  const h = harness();
  h.dealer.st.mode = 'blocked';
  const r = await h.run();
  assert.equal(r.status, 'failed_blocked');
  assert.equal(h.dealer.st.requests.length, 1, 'one request, then it stopped');
  const st = await getState(h.db);
  assert.ok(st.blocked_until);
  h.clock.advance(30);
  const again = await h.run();
  assert.match(again.skipped, /cooling down/);
  const api = await h.api();
  assert.equal(api.total, 0);
  assert.equal(api.stale, true);
});

test('robots.txt that disallows the listing path is obeyed', async () => {
  const db = fakeD1();
  const dealer = fakeDealer({ lot: makeLot(40, 8), robots: 'User-agent: *\nDisallow: /new-vehicles/\n' });
  const r = await runSync(testEnv(db), { fetchImpl: withHooks(dealer.fetchImpl, []), sleep: async () => {} });
  assert.equal(r.status, 'failed_robots');
  assert.equal(dealer.st.requests.length, 1);
});

test('304 Not Modified keeps units present and sends If-Modified-Since', async () => {
  const h = harness();
  await h.run();
  h.dealer.st.supports304 = true;
  h.clock.advance(30);
  const r = await h.run();
  assert.equal(r.status, 'ok');
  assert.equal(r.pagesNotModified, 29);
  assert.equal(r.removed, 0);
  assert.equal(h.count(), 459);
  const p1 = h.dealer.st.requests.filter((q) => q.url.endsWith('_p=1')).at(-1);
  assert.ok(p1.headers['If-Modified-Since'], 'conditional request sent');
});

test('API: filters, Build Phase hidden by default, fee disclosure, no dealer calls', async () => {
  const h = harness();
  await h.run();
  const e = await enrich(testEnv(h.db), { fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(e.decodeError, 'offline');
  const before = h.dealer.st.requests.length;
  const all = await h.api();
  const build = await h.api('include_hidden=1');
  assert.ok(build.total > all.total, 'Build Phase hidden unless asked');
  assert.ok(all.items.every((v) => v.status !== 'Build Phase'));
  const used = await h.api('condition=used&per_page=60');
  assert.ok(used.items.length > 0 && used.items.every((v) => v.condition !== 'new' && v.mileage > 0));
  const camry = await h.api('model=Camry');
  assert.ok(camry.total > 0 && camry.items.every((v) => v.model === 'Camry'));
  assert.ok(camry.facets.models.length > 1, 'model facet ignores the model filter');
  const call = await h.api('include_hidden=1&per_page=60&sort=price_desc&page=8');
  assert.ok((await h.api('q=Camry LE')).total > 0);
  assert.doesNotMatch(all.fee_disclosure, /\$899|dealer fee/i);
  assert.equal(all.stale, false);
  assert.equal(h.dealer.st.requests.length, before, 'the API never calls the dealer');
  const callForPrice = h.db.raw.prepare("SELECT price_text, price_cents FROM vehicles WHERE price_text = 'Please call for price'").get();
  assert.deepEqual({ ...callForPrice }, { price_text: 'Please call for price', price_cents: null });
  void call;
});
