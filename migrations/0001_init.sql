-- Inventory mirror for byronfindscars.com
-- vehicles: one row per VIN. A unit missing from a complete pull is soft-deleted
-- (active = 0, removed_at set) and hard-deleted 24 hours later.
CREATE TABLE IF NOT EXISTS vehicles (
  vin            TEXT PRIMARY KEY,
  stock          TEXT,
  year           INTEGER,
  make           TEXT,
  model          TEXT,
  trim           TEXT,
  drivetrain     TEXT,
  ext_color      TEXT,
  int_color      TEXT,
  mileage        INTEGER,
  price_text     TEXT,
  price_cents    INTEGER,
  status         TEXT,
  location       TEXT,
  detail_url     TEXT,
  photo_url      TEXT,
  condition      TEXT,
  first_seen     TEXT NOT NULL,
  last_seen      TEXT NOT NULL,
  active         INTEGER NOT NULL DEFAULT 1,
  removed_at     TEXT
);
CREATE INDEX IF NOT EXISTS vehicles_active ON vehicles(active, condition, model);

-- One row per sync cycle.
CREATE TABLE IF NOT EXISTS runs (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at         TEXT NOT NULL,
  finished_at        TEXT,
  trigger            TEXT,
  pages_ok           INTEGER DEFAULT 0,
  pages_not_modified INTEGER DEFAULT 0,
  pages_failed       INTEGER DEFAULT 0,
  rows_parsed        INTEGER DEFAULT 0,
  rows_excluded      INTEGER DEFAULT 0,
  rows_kept          INTEGER DEFAULT 0,
  added              INTEGER DEFAULT 0,
  removed            INTEGER DEFAULT 0,
  http_statuses      TEXT,
  status             TEXT,
  message            TEXT
);

-- Per-page validators so unchanged pages can answer 304, and the VINs that page
-- held last time so a 304 still counts those units as present.
CREATE TABLE IF NOT EXISTS page_cache (
  page          INTEGER PRIMARY KEY,
  last_modified TEXT,
  etag          TEXT,
  vins          TEXT,
  fetched_at    TEXT
);

-- Raw HTML of any page that failed to parse, so selectors can be repaired
-- without crawling again. Only the newest 60 are kept.
CREATE TABLE IF NOT EXISTS raw_pages (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id    INTEGER,
  page      INTEGER,
  url       TEXT,
  http      INTEGER,
  reason    TEXT,
  html      TEXT,
  saved_at  TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  run_id    INTEGER,
  kind      TEXT NOT NULL,
  message   TEXT NOT NULL,
  delivered TEXT
);

-- Small key/value store: cadence, consecutive failures, cooldowns, last good count.
CREATE TABLE IF NOT EXISTS sync_state (
  k TEXT PRIMARY KEY,
  v TEXT
);
