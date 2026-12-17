import { loadConfig } from './config.js';
import { getState } from './sync.js';
import { captureSetupHtml } from './capture.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ct = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' }) + ' CT' : '—');

export async function statusPage(request, env) {
  const cfg = loadConfig(env);
  const db = env.DB;
  const key = new URL(request.url).searchParams.get('key') || '';
  const [st, runs, alerts, raws, n] = await Promise.all([
    getState(db),
    db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 60').all(),
    db.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT 40').all(),
    db.prepare('SELECT id, run_id, page, url, http, reason, saved_at, length(html) AS bytes FROM raw_pages ORDER BY id DESC LIMIT 30').all(),
    db.prepare('SELECT COUNT(*) AS n FROM vehicles WHERE active = 1').first(),
  ]);
  const row = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Inventory sync status</title><style>
body{font:14px/1.5 system-ui,sans-serif;background:#0a0a0b;color:#ddd;margin:0;padding:24px}h1,h2{color:#fff;margin:24px 0 8px}
table{border-collapse:collapse;width:100%;font-size:12.5px}td,th{border-bottom:1px solid #26262a;padding:6px 8px;text-align:left;vertical-align:top}
th{color:#999;font-weight:600}.ok{color:#5ad17a}.bad{color:#ff5a5f}.kv{display:grid;grid-template-columns:max-content 1fr;gap:4px 18px}
code{color:#ffb3b5}a{color:#ff6b70}form{margin:12px 0}button{background:#d71920;color:#fff;border:0;padding:9px 16px;font-weight:700;cursor:pointer}
</style></head><body>
<h1>Inventory sync</h1>
<div class="kv">
<b>Source</b><span>${esc(cfg.source.baseUrl + cfg.source.listPath)}?${esc(cfg.source.pageParam)}=N</span>
<b>Crawler identifies as</b><code>${esc(cfg.source.userAgent)}</code>
<b>Inventory comes from</b><span>${env.FEED_URL ? 'dealer feed (FEED_URL), pulled every cycle' : st.last_source === 'upload' ? 'uploaded file' : st.last_source === 'capture' ? 'one-tap capture' : 'crawling the dealer site'}</span>
<b>Units shown on site</b><span>${n?.n || 0}</span>
<b>Last good pull</b><span>${ct(st.last_success_at)}</span>
<b>Last attempt</b><span>${ct(st.last_attempt_at)}</span>
<b>Cadence</b><span>${esc(st.cadence_minutes || cfg.cadence.normalMinutes)} min</span>
<b>Failed cycles in a row</b><span>${esc(st.consecutive_failures || 0)}</span>
<b>Cooling down until</b><span>${ct(st.blocked_until)}</span>
<b>Excluded locations</b><span>${esc(cfg.excludedLocations.join(', ') || 'none')}</span>
<b>Alert webhook</b><span>${cfg.alertWebhookUrl ? 'set' : 'not set — alerts only appear here'}</span>
</div>
<form method="post" action="/admin/sync?key=${esc(key)}&force=1"><button>Run a cycle now</button> <small>(takes about a minute; ignores the cool-down)</small></form>
${captureSetupHtml(env, cfg.captureKey || cfg.adminKey)}
<h2>Load inventory from a file</h2>
<p>Upload the store's inventory export (CSV, tab-separated or JSON). It replaces what the site shows: units not in the file come off the site.
Needs a VIN column; Year, Make, Model, Trim, Stock, Price/Internet Price/MSRP, Status, Mileage, Color, Location and Photo URL columns are used when present.</p>
<form id="imp"><input type="file" id="impfile" accept=".csv,.tsv,.txt,.json,text/csv"> <button>Upload and replace inventory</button></form>
<pre id="impout" style="white-space:pre-wrap;color:#bbb"></pre>
<script>
document.getElementById('imp').onsubmit=async(e)=>{e.preventDefault();const f=document.getElementById('impfile').files[0];const o=document.getElementById('impout');
if(!f){o.textContent='Choose a file first.';return}o.textContent='Uploading '+f.name+'…';
try{const r=await fetch('/admin/import?key='+encodeURIComponent(${JSON.stringify(key)}),{method:'POST',headers:{'content-type':'text/plain'},body:await f.text()});
const d=await r.json();o.textContent=(d.message||d.error||'')+'\n\n'+JSON.stringify({rows:d.rows,kept:d.kept,added:d.added,removed:d.removed,excluded:d.excluded,columns:d.columns,problems:d.problems},null,1);
if(r.ok)setTimeout(()=>location.reload(),2500)}catch(err){o.textContent='Upload failed: '+err}};
</script>
<h2>Alerts</h2><table><tr><th>When</th><th>Kind</th><th>Message</th><th>Delivered</th></tr>
${(alerts.results || []).map((a) => row([ct(a.at), esc(a.kind), esc(a.message), esc(a.delivered)])).join('') || row(['—', '', 'none', ''])}</table>
<h2>Run log</h2><table><tr><th>#</th><th>Started</th><th>Status</th><th>Pages ok / 304 / failed</th><th>Parsed</th><th>Excluded</th><th>Kept</th><th>+ / −</th><th>HTTP</th><th>Notes</th></tr>
${(runs.results || []).map((r) => row([r.id, ct(r.started_at), `<span class="${/^ok/.test(r.status) ? 'ok' : 'bad'}">${esc(r.status)}</span>`, `${r.pages_ok} / ${r.pages_not_modified} / ${r.pages_failed}`, r.rows_parsed, r.rows_excluded, r.rows_kept, `${r.added} / ${r.removed}`, `<code>${esc(r.http_statuses)}</code>`, esc(r.message)])).join('')}</table>
<h2>Saved raw pages</h2><table><tr><th>#</th><th>Run</th><th>Page</th><th>HTTP</th><th>Reason</th><th>Size</th><th>Saved</th></tr>
${(raws.results || []).map((r) => row([`<a href="/status/raw/${r.id}?key=${esc(key)}">${r.id}</a>`, r.run_id, r.page, r.http ?? '', esc(r.reason), (r.bytes || 0).toLocaleString() + ' B', ct(r.saved_at)])).join('') || row(['—', '', '', '', 'none', '', ''])}</table>
</body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

export async function rawPage(request, env, id) {
  const r = await env.DB.prepare('SELECT html FROM raw_pages WHERE id = ?').bind(+id || 0).first();
  if (!r) return new Response('Not found', { status: 404 });
  return new Response(r.html || '', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
