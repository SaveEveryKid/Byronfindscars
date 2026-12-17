// byronfindscars.com
//   cron (every 30 min)  inventory sync  -> D1
//   /api/inventory       inventory JSON from D1 (never touches the dealer site)
//   /api/status          freshness
//   /status?key=         run log, alerts, raw pages (ADMIN_KEY)
//   POST /admin/sync?key=  run one cycle now
//   POST /admin/import?key= load inventory from a dealer export (CSV/TSV/JSON body)
//   everything else      static files from /public, bundled into the script

import { runSync } from './sync.js';
import { inventory, status } from './api.js';
import { statusPage, rawPage } from './status.js';
import { loadConfig } from './config.js';
import { serveStatic } from './static.js';
import { importInventory, importFromFeed } from './importer.js';
import { ingestCapture, capturePage, expireUnseen, isSourceUrl } from './capture.js';
import { enrich } from './enrich.js';

const keyOk = (request, env) => {
  const cfg = loadConfig(env);
  if (!cfg.adminKey) return false;
  const u = new URL(request.url);
  const given = u.searchParams.get('key') || (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (given.length !== cfg.adminKey.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ cfg.adminKey.charCodeAt(i);
  return diff === 0;
};
// The capture key only opens the capture window and its save endpoint.
const captureKeyOk = (request, env) => {
  const cfg = loadConfig(env);
  const given = new URL(request.url).searchParams.get('key') || '';
  for (const k of [cfg.captureKey, cfg.adminKey]) {
    if (!k || given.length !== k.length) continue;
    let diff = 0;
    for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ k.charCodeAt(i);
    if (diff === 0) return true;
  }
  return false;
};
const deny = () => new Response('Not found', { status: 404 });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p === '/api/inventory' && request.method === 'GET') return await inventory(request, env);
      if (p === '/api/status' && request.method === 'GET') return await status(request, env);
      if (p === '/status') return keyOk(request, env) ? await statusPage(request, env) : deny();
      if (p.startsWith('/status/raw/')) return keyOk(request, env) ? await rawPage(request, env, p.split('/').pop()) : deny();
      if (p === '/admin/sync' && request.method === 'POST') {
        if (!keyOk(request, env)) return deny();
        const result = await runSync(env, { trigger: 'manual', force: url.searchParams.get('force') === '1' });
        return new Response(JSON.stringify(result, null, 2), { headers: { 'content-type': 'application/json' } });
      }
      if (p === '/capture' && request.method === 'GET') {
        return captureKeyOk(request, env) ? capturePage(env, url.searchParams.get('key')) : deny();
      }
      if (p === '/admin/capture' && (request.method === 'POST' || request.method === 'OPTIONS')) {
        const origin = request.headers.get('origin') || '';
        const cfg = loadConfig(env);
        const cors = isSourceUrl(cfg, origin) ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', vary: 'origin' } : {};
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
        if (!captureKeyOk(request, env)) return deny();
        let body;
        try { body = JSON.parse(await request.text()); } catch { body = {}; }
        const result = await ingestCapture(env, body || {});
        if (result.ok) ctx.waitUntil(enrich(env).catch((e) => console.error('enrich', e)));
        return new Response(JSON.stringify(result), { status: result.ok ? 200 : 422, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors } });
      }
      if (p === '/admin/enrich' && request.method === 'POST') {
        if (!keyOk(request, env)) return deny();
        return new Response(JSON.stringify(await enrich(env)), { headers: { 'content-type': 'application/json' } });
      }
      if (p === '/admin/import' && request.method === 'POST') {
        if (!keyOk(request, env)) return deny();
        const text = await request.text();
        if (!text.trim()) return new Response(JSON.stringify({ error: 'empty file' }), { status: 400, headers: { 'content-type': 'application/json' } });
        const result = await importInventory(env, text, { source: 'upload' });
        if (result.status === 'ok') ctx.waitUntil(enrich(env).catch((e) => console.error('enrich', e)));
        return new Response(JSON.stringify(result, null, 2), { status: result.status === 'ok' ? 200 : 422, headers: { 'content-type': 'application/json' } });
      }
      if (p.startsWith('/api/')) return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    } catch (e) {
      console.error('request failed', p, e?.stack || e);
      return new Response(JSON.stringify({ error: 'temporarily unavailable' }), { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '30' } });
    }
    return serveStatic(request);
  },

  async scheduled(event, env, ctx) {
    const expired = await expireUnseen(env);
    if (expired) console.log('expired unseen units', expired);
    try { console.log('enrich', JSON.stringify(await enrich(env))); } catch (e) { console.error('enrich', e); }
    // A dealer-provided feed, when configured, replaces crawling.
    if (env.FEED_URL) {
      const r = await importFromFeed(env);
      console.log('feed import', JSON.stringify(r));
      return;
    }
    const result = await runSync(env, { trigger: 'cron' });
    console.log('sync', JSON.stringify({ ...result, alerts: result.alerts?.length }));
  },
};
