# byronfindscars.com

Byron Green's site: red-and-black storefront plus a mirror of Singing River's inventory,
on Cloudflare Workers + D1.

```
public/            static site (index.html, css, js, fonts, img, recents/, refer/)
src/worker.js      routes: /api/inventory, /api/status, /status, /admin/sync, cron
src/sync.js        the 30-minute inventory cycle
src/parse.js       listing-page parser (JSON-LD / embedded JSON / card text, merged by VIN)
src/config.js      every tunable; values come from wrangler.jsonc [vars]
migrations/        D1 schema (vehicles, runs, page_cache, raw_pages, alerts, sync_state)
test/              node --test suite + a local fake dealer (test/mock-dealer.mjs)
```

## How the inventory mirror behaves

- **Source**: `SOURCE_BASE_URL` + `SOURCE_LIST_PATH` + `?_p=N`. No `search=` parameter.
- **Polite crawl**: one request at a time, `PAGE_DELAY_MS` (1.5 s) between pages, honest
  user-agent (`CRAWLER_USER_AGENT`), robots.txt obeyed, `If-Modified-Since` / `If-None-Match` sent.
- **Retries**: 429 / 5xx / network errors back off 2 s, 8 s, 30 s, then the cycle aborts.
- **Blocks**: a 403 or a bot-check page stops the cycle immediately and starts a cool-down
  (`BLOCK_COOLDOWN_MINUTES`). There is no browser disguise and no headless fallback.
- **Snapshot safety**: a failed or partial cycle changes nothing; the site keeps serving
  the last good pull and marks it stale after `STALE_AFTER_MINUTES`.
- **Sales**: a VIN missing from a complete pull is soft-deleted, then hard-deleted after
  `HARD_DELETE_AFTER_HOURS`.
- **Exclusions**: `EXCLUDED_LOCATIONS` (Steve Rayman Chevrolet).
- **Condition**: a mileage value means used; no mileage means new.
- **Build Phase** units are stored but hidden unless the visitor ticks "Include factory allocations".
- **Two failed cycles in a row** widen the cadence to 60 minutes until a cycle succeeds.
- **Alerts** (two failed cycles, >25 % drop in parsed rows, 0 rows parsed) are written to
  the `alerts` table and POSTed to `ALERT_WEBHOOK_URL` if set (Slack-style `{"text": ...}`).
  A >25 % drop also holds removals for that cycle.
- **Parse failures** save the raw HTML (`raw_pages`), viewable from `/status`.

## Run it

```bash
npm install
npm test                                     # 17 tests: parser + full sync cycles + API
node test/mock-dealer.mjs 8899 &             # fake dealer with 574 units
npx wrangler d1 migrations apply byronfindscars --local
echo 'ADMIN_KEY=localtest' > .dev.vars
npx wrangler dev --var SOURCE_BASE_URL:http://127.0.0.1:8899 --var PAGE_DELAY_MS:50
curl -X POST 'http://127.0.0.1:8787/admin/sync?key=localtest&force=1'
```

Operations page: `/status?key=ADMIN_KEY` (run log, alerts, saved raw pages, "run a cycle now").

## Switching to an authorized dealer feed

If the store provides a CSV/XML feed, add a reader that produces the same vehicle objects
`parseListingPage` returns and call it from `runSync` in place of the page loop; everything
after "apply" (upsert, deletes, guards, alerts) stays the same.

## Deploying

Static files in `public/` are bundled into the Worker script at build time
(`scripts/build-static.mjs`, run automatically by `wrangler deploy`), so a
deploy is a single script upload:

    npx wrangler d1 migrations apply byronfindscars --remote
    npx wrangler deploy
    npx wrangler secret put ADMIN_KEY

## Loading inventory from the store's own export

The dealer website blocks the crawler, so inventory can also come straight from
the store:

- **Upload:** open `/status?key=ADMIN_KEY`, choose the inventory export (CSV,
  tab-separated or JSON) and press *Upload and replace inventory*. The file is
  the whole lot: units not in it come off the site.
- **Feed:** if the store's inventory provider gives a feed URL, set it as
  `FEED_URL` (`npx wrangler secret put FEED_URL`). The cron then pulls the feed
  every cycle instead of crawling.

A VIN column is required. Year, Make, Model, Trim, Stock, Internet Price / Price
/ MSRP, Status, Mileage, Exterior/Interior Color, Location, Photo/Image URL(s),
VDP URL and New/Used columns are used when present (common header spellings are
recognised; see `src/importer.js`).

## One-tap capture (current inventory source)

The dealer site refuses the crawler (`SYNC_ENABLED` is `false`), so Byron
captures inventory himself: he browses Singing River's new-vehicles pages and
taps the **Save to BFC** bookmark on each one (set up from `/status`). The page
he is looking at is sent to `/admin/capture` and its cars are saved; cars at
other stores are skipped. Cars not captured for `CAPTURE_KEEP_DAYS` (5) come off
the site. Pages the parser can't read are kept under "Saved raw pages" on
`/status` for repair. Secret: `CAPTURE_KEY` (only opens capture).
