// Everything a dealer redesign, a new store, or a policy change would touch lives
// here or in wrangler.jsonc [vars] — not in the crawl or parse code.

const str = (env, k, d = '') => (typeof env[k] === 'string' && env[k].trim() ? env[k].trim() : d);
const int = (env, k, d) => {
  const n = parseInt(str(env, k, ''), 10);
  return Number.isFinite(n) ? n : d;
};
const list = (env, k, d) => {
  const raw = str(env, k, '');
  if (!raw) return d;
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) return v.map(String);
  } catch {}
  return raw.split('|').map((s) => s.trim()).filter(Boolean);
};

export function loadConfig(env = {}) {
  return {
    siteUrl: str(env, 'SITE_URL', 'https://byronfindscars.com').replace(/\/$/, ''),

    source: {
      // e.g. https://www.singingrivertoyota.com — never hardcoded in the crawler.
      baseUrl: str(env, 'SOURCE_BASE_URL', '').replace(/\/$/, ''),
      // Listing path; the page number is appended as ?_p=N. Do not add search=.
      listPath: str(env, 'SOURCE_LIST_PATH', '/new-vehicles/'),
      pageParam: str(env, 'SOURCE_PAGE_PARAM', '_p'),
      maxPages: int(env, 'SOURCE_MAX_PAGES', 60),
      pageDelayMs: int(env, 'PAGE_DELAY_MS', 1500),
      // Backoff between retries of one page on 429 / 5xx / network errors.
      retryDelaysMs: list(env, 'RETRY_DELAYS_MS', ['2000', '8000', '30000']).map(Number),
      fetchTimeoutMs: int(env, 'FETCH_TIMEOUT_MS', 30000),
      // The crawler says who it is. No browser disguise.
      userAgent: str(
        env,
        'CRAWLER_USER_AGENT',
        'ByronFindsCarsInventorySync/1.0 (+https://byronfindscars.com/about-this-site)'
      ),
      enabled: str(env, 'SYNC_ENABLED', 'true') !== 'false',
    },

    // Rows whose location contains any of these (case-insensitive) are dropped.
    excludedLocations: list(env, 'EXCLUDED_LOCATIONS', []),

    cadence: {
      normalMinutes: int(env, 'CADENCE_MINUTES', 30),
      degradedMinutes: int(env, 'DEGRADED_CADENCE_MINUTES', 60),
      failuresBeforeDegrade: int(env, 'FAILURES_BEFORE_DEGRADE', 2),
      // After a block (403 / challenge page) wait at least this long before trying again.
      blockCooldownMinutes: int(env, 'BLOCK_COOLDOWN_MINUTES', 60),
    },

    staleAfterMinutes: int(env, 'STALE_AFTER_MINUTES', 75),
    // Inventory loaded from an uploaded file is updated by hand, so it goes stale later.
    importStaleAfterHours: int(env, 'IMPORT_STALE_AFTER_HOURS', 48),
    // Cars not seen (by capture, upload, feed or crawl) for this many days come off the site.
    captureKeepDays: int(env, 'CAPTURE_KEEP_DAYS', 5),
    captureKey: str(env, 'CAPTURE_KEY', ''),
    hardDeleteAfterHours: int(env, 'HARD_DELETE_AFTER_HOURS', 24),
    dropAlertFraction: Number(str(env, 'DROP_ALERT_FRACTION', '0.25')),

    // Status values that are hidden unless the visitor asks for them.
    hiddenStatusesByDefault: list(env, 'HIDDEN_STATUSES', ['Build Phase']),

    feeDisclosure: str(
      env,
      'FEE_DISCLOSURE',
      'Prices are as listed by Singing River Toyota. Tax, title and tags are not included.'
    ),

    alertWebhookUrl: str(env, 'ALERT_WEBHOOK_URL', ''),
    adminKey: str(env, 'ADMIN_KEY', ''),
  };
}
