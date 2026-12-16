// Alerts are always written to the alerts table (visible on /status).
// If ALERT_WEBHOOK_URL is set, each alert is also POSTed there as {"text": "..."},
// which Slack incoming webhooks, Discord (/slack suffix) and most chat tools accept.

export async function raiseAlert(db, cfg, { runId = null, kind, message }, fetchImpl = fetch) {
  const at = new Date().toISOString();
  const res = await db
    .prepare('INSERT INTO alerts (at, run_id, kind, message) VALUES (?, ?, ?, ?)')
    .bind(at, runId, kind, message)
    .run();
  const id = res?.meta?.last_row_id ?? null;
  let delivered = 'not configured';
  if (cfg.alertWebhookUrl) {
    try {
      const r = await fetchImpl(cfg.alertWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `[byronfindscars inventory] ${kind}: ${message}` }),
        signal: AbortSignal.timeout(10000),
      });
      delivered = r.ok ? 'sent ' + new Date().toISOString() : 'failed: HTTP ' + r.status;
    } catch (e) {
      delivered = 'failed: ' + (e?.message || 'network');
    }
  }
  if (id != null) await db.prepare('UPDATE alerts SET delivered = ? WHERE id = ?').bind(delivered, id).run();
  return { id, kind, message, delivered };
}
