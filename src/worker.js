// byronfindscars.com
//   cron (every 30 min)  inventory sync  -> D1
//   /api/inventory       inventory JSON from D1 (never touches the dealer site)
//   /api/status          freshness
//   /status?key=         run log, alerts, raw pages (ADMIN_KEY)
//   POST /admin/sync?key=  run one cycle now
//   everything else      static files from /public, bundled into the script

import { runSync } from './sync.js';
import { inventory, status } from './api.js';
import { statusPage, rawPage } from './status.js';
import { loadConfig } from './config.js';
import { serveStatic } from './static.js';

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
      if (p.startsWith('/api/')) return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    } catch (e) {
      console.error('request failed', p, e?.stack || e);
      return new Response(JSON.stringify({ error: 'temporarily unavailable' }), { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '30' } });
    }
    return serveStatic(request);
  },

  async scheduled(event, env, ctx) {
    const result = await runSync(env, { trigger: 'cron' });
    console.log('sync', JSON.stringify({ ...result, alerts: result.alerts?.length }));
  },
};
