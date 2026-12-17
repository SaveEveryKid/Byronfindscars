// Serves the files bundled from public/ (see scripts/build-static.mjs).
import files from './static-manifest.js';

const cacheFor = (path, type) =>
  type.startsWith('text/html') || path === '/robots.txt' || path === '/sitemap.xml'
    ? 'public, max-age=0, must-revalidate'
    : 'public, max-age=86400';

export function serveStatic(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const url = new URL(request.url);
  let path = decodeURIComponent(url.pathname);
  if (path.endsWith('/index.html')) {
    url.pathname = path.slice(0, -'index.html'.length);
    return Response.redirect(url.toString(), 307);
  }
  let file = files[path.endsWith('/') ? path + 'index.html' : path];
  if (!file && !path.endsWith('/') && files[path + '/index.html']) {
    url.pathname = path + '/';
    return Response.redirect(url.toString(), 307);
  }
  if (!file) {
    return new Response('<!doctype html><title>Not found</title><p>Page not found. <a href="/">Back to byronfindscars.com</a></p>',
      { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  const headers = { 'content-type': file.type, etag: file.etag, 'cache-control': cacheFor(path, file.type), 'x-content-type-options': 'nosniff' };
  if (request.headers.get('if-none-match') === file.etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === 'HEAD' ? null : file.body, { headers });
}
