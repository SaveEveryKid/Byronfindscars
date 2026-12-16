/* ============================================================
   INVENTORY — reads only /api/inventory on this site.
   The dealer's site is never called from the browser.
   ============================================================ */
(function(){
  const PHONE = '+12567620959';
  const APPLE = /iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const sms = body => 'sms:' + PHONE + (APPLE ? '&' : '?') + 'body=' + encodeURIComponent(body);
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const state = { condition: '', model: '', q: '', sort: 'recent', page: 1, hidden: false };
  let first = true;

  const ago = iso => {
    if (!iso) return '';
    const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 48) return h + (h === 1 ? ' hr ago' : ' hrs ago');
    return Math.round(h / 24) + ' days ago';
  };
  const money = v => (v.price_cents != null ? '$' + Math.round(v.price_cents / 100).toLocaleString('en-US') : null);
  const title = v => [v.year, v.make, v.model].filter(Boolean).join(' ');
  const CAR = '<svg viewBox="0 0 120 50" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="M8 36h8m20 0h46m20 0h10V26l-14-4-16-12H40L24 22H10z"/><circle cx="26" cy="38" r="7"/><circle cx="92" cy="38" r="7"/></svg>';

  function card(v) {
    const t = title(v);
    const p = money(v);
    const badges = [];
    if (v.condition === 'new') badges.push('<span class="bdg white">New</span>');
    else if (v.condition === 'certified') badges.push('<span class="bdg red">Certified</span>');
    else badges.push('<span class="bdg">Used</span>');
    if (v.status === 'In Transit') badges.push('<span class="bdg amber">In transit</span>');
    if (v.status === 'Sale Pending') badges.push('<span class="bdg amber">Sale pending</span>');
    if (v.status === 'Build Phase') badges.push('<span class="bdg amber">Allocation</span>');
    if (Date.now() - new Date(v.first_seen) < 3 * 86400000 && window.__inventoryMature) badges.push('<span class="bdg red">Just in</span>');
    const specs = [v.ext_color, v.drivetrain, v.mileage ? v.mileage.toLocaleString('en-US') + ' mi' : null, v.stock ? 'Stock #' + v.stock : null]
      .filter(Boolean).map(s => '<span>' + esc(s) + '</span>').join('');
    const where = v.location && !/singing river toyota/i.test(v.location) ? '<div class="where">At ' + esc(v.location) + '</div>' : '';
    const ref = t + (v.trim ? ' ' + v.trim : '') + (v.stock ? ' (stock #' + v.stock + ')' : '') + ', VIN ' + v.vin;
    const statusLine = v.status === 'In Transit' ? 'On its way to the store'
      : v.status === 'Sale Pending' ? 'Sale pending, ask about backups'
      : v.status === 'Build Phase' ? 'Factory allocation, not built yet'
      : 'In stock';
    const img = v.photo_url
      ? '<img src="' + esc(v.photo_url) + '" alt="' + esc(t) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">'
      : '<div class="noimg">' + CAR + 'Photo coming</div>';
    return '<article class="car">' +
      '<div class="ph">' + img + '<div class="badges">' + badges.join('') + '</div></div>' +
      '<div class="body">' +
        '<h3>' + esc(t || 'Vehicle') + (v.trim ? '<small>' + esc(v.trim) + '</small>' : '') + '</h3>' +
        (p ? '<div class="price">' + p + '<sup>*</sup></div>' : '<div class="price call">' + esc(v.price_text || 'Call for price') + '</div>') +
        '<div class="specs">' + specs + '</div>' + where +
        '<div class="verified"><span class="dot' + (v.status && v.status !== 'In Stock' ? ' warn' : '') + '"></span>' + statusLine + ' · checked ' + ago(v.last_seen) + '</div>' +
      '</div>' +
      '<div class="actions">' +
        (v.detail_url ? '<a href="' + esc(v.detail_url) + '" target="_blank" rel="noopener nofollow">Details</a>' : '<a aria-disabled="true">Details</a>') +
        '<a href="' + esc(sms('Hi Byron, I have a question about the ' + ref + '.')) + '">Ask Byron</a>' +
        '<a href="' + esc(sms('Hi Byron, can you send me your best out-the-door number on the ' + ref + '?')) + '">Get my price</a>' +
      '</div></article>';
  }

  // Broken photo -> placeholder (event delegation keeps markup free of inline handlers)
  document.addEventListener('error', e => {
    const img = e.target;
    if (img.tagName === 'IMG' && img.closest('.ph')) {
      const d = document.createElement('div');
      d.className = 'noimg';
      d.innerHTML = CAR + 'Photo coming';
      img.replaceWith(d);
    }
  }, true);

  function query() {
    const p = new URLSearchParams();
    if (state.condition) p.set('condition', state.condition);
    if (state.model) p.set('model', state.model);
    if (state.q) p.set('q', state.q);
    if (state.sort && state.sort !== 'recent') p.set('sort', state.sort);
    if (state.hidden) p.set('include_hidden', '1');
    if (state.page > 1) p.set('page', state.page);
    p.set('per_page', '24');
    return p.toString();
  }

  function renderHero(d) {
    const el = $('heroLive');
    const n = d.facets.conditions.reduce((a, c) => a + c.n, 0);
    if (!d.last_success_at || !n) {
      el.innerHTML = '<span><span class="dot off"></span>Live inventory is being set up. Text me and I\'ll check the lot for you.</span>';
      return;
    }
    el.innerHTML = '<span><span class="dot' + (d.stale ? ' warn' : '') + '"></span>Inventory checked <b>' + ago(d.last_success_at) + '</b></span><span><b>' + n.toLocaleString('en-US') + '</b> vehicles at Singing River</span>';
  }

  function renderTiles(d) {
    const models = d.facets.models.slice(0, 12);
    if (!models.length) { $('shopby').hidden = true; return; }
    $('shopby').hidden = false;
    $('tiles').innerHTML = models.map(m => '<button type="button" class="tile" data-model="' + esc(m.model) + '"><span class="mk">' + esc(m.make || '') + '</span><b>' + esc(m.model) + '</b><span class="n">' + m.n + ' available</span></button>').join('');
    const sel = $('smodel');
    sel.innerHTML = '<option value="">Any model</option>' + d.facets.models.map(m => '<option value="' + esc(m.model) + '">' + esc(m.model) + ' (' + m.n + ')</option>').join('');
    sel.value = state.model;
    $('viewAll').textContent = 'View all ' + d.total.toLocaleString('en-US') + ' →';
  }

  function renderChips() {
    const chips = [];
    if (state.model) chips.push(['model', state.model]);
    if (state.q) chips.push(['q', '“' + state.q + '”']);
    $('activeChips').innerHTML = chips.map(([k, label]) => '<button type="button" aria-pressed="true" data-clear="' + k + '">' + esc(label) + ' ✕</button>').join('') +
      (chips.length > 1 ? '<button type="button" data-clear="all">Clear all</button>' : '');
  }

  async function load(scroll) {
    const grid = $('grid');
    grid.setAttribute('aria-busy', 'true');
    renderChips();
    let d;
    try {
      const r = await fetch('/api/inventory?' + query(), { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(r.status);
      d = await r.json();
    } catch (e) {
      grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><div><h3>Inventory won\'t load right now</h3><p>That\'s on my end, not yours. Text me what you\'re looking for and I\'ll check the lot myself.</p></div><a class="btn" href="sms:' + PHONE + '">Text Byron</a></div>';
      grid.setAttribute('aria-busy', 'false');
      if (first) $('heroLive').innerHTML = '<span><span class="dot off"></span>Text me and I\'ll check the lot for you.</span>';
      return;
    }
    // "Just in" badges only make sense once the mirror has some history.
    window.__inventoryMature = d.facets.conditions.length > 0 && d.last_success_at && d.items.some(v => Date.now() - new Date(v.first_seen) > 3 * 86400000);
    if (first) { renderHero(d); renderTiles(d); }
    const stale = $('stale');
    if (d.last_success_at && d.stale) {
      stale.hidden = false;
      stale.innerHTML = '<span>⚠</span><span>These listings were last confirmed ' + ago(d.last_success_at) + '. Some may have sold since. I\'ll confirm any of them for you by text.</span>';
    } else stale.hidden = true;

    if (!d.items.length) {
      const neverLoaded = !d.last_success_at && !d.facets.conditions.length;
      grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><div>' + (neverLoaded
        ? '<h3>Live inventory is on its way</h3><p>Listings from Singing River will show up here as soon as the inventory connection is live. Until then, tell me what you want and I\'ll check the lot, the trades that aren\'t posted yet, and the other stores I know.</p>'
        : '<h3>Nothing matches that right now</h3><p>Try fewer filters, or let me look. If it isn\'t on the lot, I\'ll check fresh trades and the other stores I know.</p>') +
        '</div><a class="btn" href="#order">Find my car</a></div>';
      $('pager').hidden = true;
      $('count').textContent = '';
    } else {
      grid.innerHTML = d.items.map(card).join('');
      $('count').textContent = d.total.toLocaleString('en-US') + ' vehicle' + (d.total === 1 ? '' : 's');
      $('pager').hidden = d.pages <= 1;
      $('prev').disabled = d.page <= 1;
      $('next').disabled = d.page >= d.pages;
      $('pageInfo').textContent = 'Page ' + d.page + ' of ' + d.pages;
    }
    grid.setAttribute('aria-busy', 'false');
    first = false;
    if (scroll) $('inventory').scrollIntoView({ block: 'start' });
  }

  function syncControls() {
    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cond === state.condition)));
    $('scond').value = state.condition;
    $('smodel').value = state.model;
    $('ssort').value = state.sort;
    $('sq').value = state.q;
    $('showBuild').checked = state.hidden;
  }
  const go = (patch, scroll = true) => { Object.assign(state, { page: 1 }, patch); syncControls(); load(scroll); };

  $('searchForm').addEventListener('submit', e => { e.preventDefault(); go({ q: $('sq').value.trim(), condition: $('scond').value, model: $('smodel').value, sort: $('ssort').value }); });
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => go({ condition: b.dataset.cond }, false)));
  $('showBuild').addEventListener('change', e => go({ hidden: e.target.checked }, false));
  $('tiles').addEventListener('click', e => { const t = e.target.closest('[data-model]'); if (t) go({ model: t.dataset.model }); });
  $('activeChips').addEventListener('click', e => { const k = e.target.closest('[data-clear]')?.dataset.clear; if (!k) return; go(k === 'all' ? { model: '', q: '' } : { [k]: '' }, false); });
  $('prev').addEventListener('click', () => { state.page--; load(true); });
  $('next').addEventListener('click', () => { state.page++; load(true); });
  document.querySelectorAll('[data-quick]').forEach(a => a.addEventListener('click', () => go({ condition: a.dataset.quick })));

  const menu = $('menuBtn'), nav = $('nav');
  menu.addEventListener('click', () => { const open = nav.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); });
  nav.addEventListener('click', e => { if (e.target.closest('a')) { nav.classList.remove('open'); menu.setAttribute('aria-expanded', 'false'); } });
  const trade = $('tradeText');
  if (trade) trade.href = sms('Hi Byron, I\'d like a number on my trade. It\'s a ');

  load(false);
})();
