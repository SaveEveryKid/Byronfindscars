// Local stand-in for the dealer site, for `wrangler dev` runs:
//   node test/mock-dealer.mjs [port]   then set SOURCE_BASE_URL=http://127.0.0.1:<port>
// Serves 574 synthetic units over 29 pages (including Georgia rows) with photo URLs
// pointing at placeholder images this server also serves.
import http from 'node:http';
import { makeLot, listingPage } from './helpers.js';

const port = +(process.argv[2] || 8899);
const lot = makeLot();
const per = 20;
const pages = Math.ceil(lot.length / per);
const colors = ['#b8bcc2', '#1c1d21', '#b3121a', '#5b6066'];
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/robots.txt') { res.end('User-agent: *\nDisallow: /wp-content/uploads/inventory/\n'); return; }
  if (u.pathname.startsWith('/photo/')) {
    const i = parseInt(u.pathname.split('/').pop(), 10) || 0;
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#2a2d33"/><rect y="200" width="400" height="100" fill="#3a3d44"/><path d="M60 205h40m60 0h120m60 0h20v-40l-40-12-50-40H150l-50 44H60z" fill="${colors[i % 4]}" stroke="#111" stroke-width="4"/><circle cx="110" cy="210" r="22" fill="#111"/><circle cx="300" cy="210" r="22" fill="#111"/></svg>`);
    return;
  }
  if (u.pathname === '/new-vehicles/') {
    const p = Math.min(+(u.searchParams.get('_p') || 1), pages);
    const slice = lot.slice((p - 1) * per, p * per);
    let html = listingPage(slice, { page: p, pages, total: lot.length });
    slice.forEach((v, k) => {
      html = html.replace(`https://di-uploads-pod37.dealerinspire.com/singingrivertoyota/uploads/2026/01/${v.vin.toLowerCase()}-1.jpg`, `http://127.0.0.1:${port}/photo/${(p - 1) * per + k}.jpg`);
    });
    res.writeHead(200, { 'content-type': 'text/html', 'last-modified': 'Wed, 16 Dec 2026 12:00:00 GMT' });
    res.end(html);
    return;
  }
  res.writeHead(404); res.end('nope');
}).listen(port, '127.0.0.1', () => console.log('mock dealer on', port));
