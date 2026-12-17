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
  // Filters live in the URL so a link like /?body=Truck&third_row=1 opens pre-filtered.
  const LISTS = ['body', 'model', 'trim', 'make', 'drivetrain', 'fuel', 'engine', 'transmission', 'color', 'feature'];
  const NUMS = ['min_price', 'max_price', 'year_min', 'year_max', 'max_miles'];
  const blank = () => ({ condition: '', q: '', sort: 'price_asc', page: 1, hidden: false, third_row: false,
    ...Object.fromEntries(LISTS.map(k => [k, []])), ...Object.fromEntries(NUMS.map(k => [k, ''])) });
  const state = blank();
  let facets = null;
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
    const specs = [v.engine, v.drivetrain, v.third_row ? '3rd row' : null, v.ext_color, v.mileage ? v.mileage.toLocaleString('en-US') + ' mi' : null, v.stock ? 'Stock #' + v.stock : null]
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

  function params(forUrl) {
    const p = new URLSearchParams();
    if (state.condition) p.set('condition', state.condition);
    for (const k of LISTS) if (state[k].length) p.set(k, state[k].join(','));
    for (const k of NUMS) if (state[k]) p.set(k, state[k]);
    if (state.third_row) p.set('third_row', '1');
    if (state.q) p.set('q', state.q);
    if (state.sort !== 'price_asc') p.set('sort', state.sort);
    if (state.hidden) p.set('include_hidden', '1');
    if (state.page > 1) p.set('page', state.page);
    if (!forUrl) p.set('per_page', '24');
    return p;
  }
  const query = () => params(false).toString();
  function readUrl() {
    const u = new URLSearchParams(location.search);
    if (['new', 'used', 'certified'].includes(u.get('condition'))) state.condition = u.get('condition');
    for (const k of LISTS) if (u.get(k)) state[k] = u.get(k).split(',').map(s => s.trim()).filter(Boolean);
    for (const k of NUMS) if (/^\d+$/.test(u.get(k) || '')) state[k] = u.get(k);
    state.third_row = u.get('third_row') === '1';
    state.q = (u.get('q') || '').slice(0, 80);
    if (u.get('sort')) state.sort = u.get('sort');
    state.hidden = u.get('include_hidden') === '1';
    state.page = Math.max(1, parseInt(u.get('page'), 10) || 1);
    return [...u.keys()].length > 0;
  }
  function writeUrl() {
    const s = params(true).toString();
    history.replaceState(null, '', location.pathname + (s ? '?' + s : '') + location.hash);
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
    sel.value = state.model.length === 1 ? state.model[0] : '';
    $('viewAll').textContent = 'View all ' + d.total.toLocaleString('en-US') + ' →';
  }

  const LABEL = { body: 'Type', model: 'Model', trim: 'Trim', make: 'Make', drivetrain: 'Drive', fuel: 'Fuel', engine: 'Engine', transmission: 'Trans', color: 'Color', feature: '' };
  const dollars = n => '$' + Number(n).toLocaleString('en-US');
  function activeFilters() {
    const out = [];
    for (const k of LISTS) for (const v of state[k]) out.push([k, v, v]);
    if (state.third_row) out.push(['third_row', '', '3rd row seating']);
    if (state.min_price) out.push(['min_price', '', 'From ' + dollars(state.min_price)]);
    if (state.max_price) out.push(['max_price', '', 'Under ' + dollars(state.max_price)]);
    if (state.year_min) out.push(['year_min', '', state.year_min + ' or newer']);
    if (state.year_max) out.push(['year_max', '', state.year_max + ' or older']);
    if (state.max_miles) out.push(['max_miles', '', 'Under ' + Number(state.max_miles).toLocaleString('en-US') + ' mi']);
    if (state.hidden) out.push(['hidden', '', 'Incl. factory allocations']);
    return out;
  }
  function renderChips() {
    const chips = activeFilters();
    if (state.q) chips.push(['q', '', '“' + state.q + '”']);
    $('activeChips').innerHTML = chips.map(([k, v, label]) => '<button type="button" aria-pressed="true" data-clear="' + k + '" data-v="' + esc(v) + '">' + esc(label) + ' ✕</button>').join('') +
      (chips.length > 1 ? '<button type="button" class="clear" data-clear="all">Clear all</button>' : '');
    const n = activeFilters().length;
    $('fcount').hidden = !n;
    $('fcount').textContent = n;
  }
  function clearOne(k, v) {
    if (k === 'all') { const keep = { sort: state.sort, condition: state.condition }; Object.assign(state, blank(), keep); return; }
    if (LISTS.includes(k)) state[k] = state[k].filter(x => x !== v);
    else if (k === 'third_row' || k === 'hidden') state[k] = false;
    else state[k] = '';
  }

  // ---------- body-type bar ----------
  const ICON = {
    '': '<svg viewBox="0 0 48 20" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="12" rx="2"/><rect x="27" y="4" width="18" height="12" rx="2"/></svg>',
    Car: '<svg viewBox="0 0 48 20" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 15h4m8 0h18m8 0h4v-4l-6-2-6-5H17L11 9H3z"/><circle cx="11" cy="15" r="3"/><circle cx="37" cy="15" r="3"/></svg>',
    Truck: '<svg viewBox="0 0 48 20" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 15h4m8 0h18m8 0h4V9H27V3H15l-5 6H3z"/><circle cx="11" cy="15" r="3"/><circle cx="37" cy="15" r="3"/></svg>',
    SUV: '<svg viewBox="0 0 48 20" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 15h4m8 0h18m8 0h4V8l-5-1-4-4H12L8 8H3z"/><circle cx="11" cy="15" r="3"/><circle cx="37" cy="15" r="3"/></svg>',
    Van: '<svg viewBox="0 0 48 20" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 15h4m8 0h18m8 0h4V5l-3-2H12L5 9H3z"/><circle cx="11" cy="15" r="3"/><circle cx="37" cy="15" r="3"/></svg>',
    row3: '<svg viewBox="0 0 48 20" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 16V5m0 11h7M20 16V5m0 11h7M32 16V5m0 11h7"/></svg>',
  };
  function renderBodyBar(f) {
    const cnt = Object.fromEntries((f.body || []).map(b => [b.v, b.n]));
    const all = (f.body || []).reduce((a, b) => a + b.n, 0);
    const btn = (key, label, n, pressed, attr) => '<button type="button" ' + attr + ' aria-pressed="' + pressed + '"' + (!n && !pressed ? ' disabled' : '') + '>' + ICON[key] + label + '<small>' + n + '</small></button>';
    const sel = state.body;
    $('bodyBar').innerHTML =
      btn('', 'All', all, !sel.length && !state.third_row, 'data-body=""') +
      ['Car', 'Truck', 'SUV', 'Van'].map(b => btn(b, b === 'SUV' ? 'SUVs' : b + 's', cnt[b] || 0, sel.includes(b), 'data-body="' + b + '"')).join('') +
      btn('row3', '3rd row', f.third_row || 0, state.third_row, 'data-third="1"');
  }

  // ---------- filter drawer ----------
  const SWATCH = { Black: '#111', White: '#f4f4f4', Silver: '#c4c7cc', Gray: '#6b6e73', Red: '#c4161c', Blue: '#2457c5', Green: '#2f6b3a', Brown: '#6b4a2f', Gold: '#c8a24a', Orange: '#e06a1b', Purple: '#6b3fa0', Other: 'linear-gradient(135deg,#c4161c,#2457c5,#c8a24a)' };
  const expanded = new Set();
  function opts(k, list, limit = 8) {
    if (!list || !list.length) return '';
    const sel = new Set(state[k]);
    // keep picked values visible even if the other filters zeroed them out
    const seen = new Set(list.map(o => o.v));
    const all = list.concat(state[k].filter(v => !seen.has(v)).map(v => ({ v, n: 0 })));
    const show = expanded.has(k) ? all : all.slice(0, limit);
    return '<div class="fopts" data-k="' + k + '">' + show.map(o =>
      '<button type="button" data-v="' + esc(o.v) + '" aria-pressed="' + sel.has(o.v) + '">' +
      (k === 'color' ? '<span class="sw" style="background:' + (SWATCH[o.v] || '#777') + '"></span>' : '') +
      esc(o.v) + ' <small>' + o.n + '</small></button>').join('') + '</div>' +
      (all.length > limit ? '<button type="button" class="fmore" data-more="' + k + '">' + (expanded.has(k) ? 'Show less' : 'Show all ' + all.length) + '</button>' : '');
  }
  const sec = (title, inner) => inner ? '<div class="fsec"><h4>' + title + '</h4>' + inner + '</div>' : '';
  function steps(lo, hi, step) { const out = []; if (lo == null || hi == null) return out; for (let x = Math.floor(lo / step) * step; x <= hi + step; x += step) out.push(x); return out; }
  function selectNum(k, label, values, fmt) {
    const cur = state[k];
    const vals = values.map(String);
    if (cur && !vals.includes(cur)) vals.push(cur);
    return '<select class="field" data-num="' + k + '" aria-label="' + label + '"><option value="">' + label + '</option>' +
      vals.map(v => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + fmt(v) + '</option>').join('') + '</select>';
  }
  function renderDrawer(f) {
    const pr = f.price || {}, yr = f.year || {};
    const pStep = (pr.max || 0) - (pr.min || 0) > 60000 ? 5000 : 2500;
    const prices = steps(pr.min, pr.max, pStep).filter(x => x > 0);
    const years = []; for (let y = yr.max; yr.min && y >= yr.min; y--) years.push(y);
    const miles = [10000, 25000, 50000, 75000, 100000, 150000];
    const m = v => dollars(v);
    let h = '';
    h += sec('Price', '<div class="frange">' + selectNum('min_price', 'No min', prices, m) + '<span>to</span>' + selectNum('max_price', 'No max', prices, m) + '</div>');
    h += sec('Vehicle type', opts('body', f.body) +
      (f.third_row || state.third_row ? '<label class="ftoggle" style="margin-top:12px"><span>3rd row seating <small class="mono" style="color:var(--muted)">' + f.third_row + '</small></span><input type="checkbox" data-bool="third_row"' + (state.third_row ? ' checked' : '') + '></label>' : ''));
    if ((f.make || []).length > 1 || state.make.length) h += sec('Make', opts('make', f.make));
    h += sec('Model', opts('model', f.model, 12));
    if (state.model.length) h += sec('Trim', opts('trim', f.trim, 10));
    h += sec('Year', years.length ? '<div class="frange">' + selectNum('year_min', 'Oldest', years, String) + '<span>to</span>' + selectNum('year_max', 'Newest', years, String) + '</div>' : '');
    if (state.condition !== 'new' && (f.miles || {}).max) h += sec('Mileage', selectNum('max_miles', 'Any miles', miles.filter(x => x < f.miles.max * 1.5), v => 'Under ' + Number(v).toLocaleString('en-US') + ' mi'));
    h += sec('Drivetrain', opts('drivetrain', f.drivetrain));
    h += sec('Engine', opts('engine', f.engine, 8));
    h += sec('Fuel', opts('fuel', f.fuel));
    h += sec('Transmission', opts('transmission', f.transmission));
    h += sec('Exterior color', opts('color', f.color, 12));
    h += sec('Features', (f.features || []).length ? opts('feature', f.features, 20) + '<p class="fnote">Features come from what the dealer lists for each car. Not sure about one? Text me and I\'ll check it.</p>' : '');
    h += sec('Availability', '<label class="ftoggle"><span>Include factory allocations (not built yet)</span><input type="checkbox" data-bool="hidden"' + (state.hidden ? ' checked' : '') + '></label>');
    const body = $('fbody'), top = body.scrollTop;
    body.innerHTML = h;
    body.scrollTop = top;
  }
  const drawer = $('fdrawer');
  let lastFocus = null;
  function openDrawer() { lastFocus = document.activeElement; drawer.hidden = false; document.body.style.overflow = 'hidden'; if (facets) renderDrawer(facets); drawer.querySelector('.fx').focus(); }
  function closeDrawer() { if (drawer.hidden) return; drawer.hidden = true; document.body.style.overflow = ''; $('inventory').scrollIntoView({ block: 'start' }); (lastFocus || $('openFilters')).focus?.(); }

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
    facets = d.facets;
    renderBodyBar(d.facets);
    if (!drawer.hidden) renderDrawer(d.facets);
    $('fApply').textContent = 'Show ' + d.total.toLocaleString('en-US') + ' vehicle' + (d.total === 1 ? '' : 's');
    writeUrl();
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
    $('smodel').value = state.model.length === 1 ? state.model[0] : '';
    $('ssort').value = state.sort;
    $('sortSel').value = state.sort;
    $('sq').value = state.q;
  }
  const go = (patch, scroll = true) => { Object.assign(state, { page: 1 }, patch); syncControls(); load(scroll); };

  $('searchForm').addEventListener('submit', e => {
    e.preventDefault();
    const m = $('smodel').value;
    go({ q: $('sq').value.trim(), condition: $('scond').value, model: m ? [m] : [], trim: [], sort: $('ssort').value });
  });
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => go({ condition: b.dataset.cond }, false)));
  $('sortSel').addEventListener('change', e => go({ sort: e.target.value }, false));
  $('tiles').addEventListener('click', e => { const t = e.target.closest('[data-model]'); if (t) go({ model: [t.dataset.model], trim: [] }); });
  $('bodyBar').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.third) return go({ third_row: !state.third_row }, false);
    const v = b.dataset.body;
    if (!v) return go({ body: [], third_row: false }, false);
    go({ body: state.body.length === 1 && state.body[0] === v ? [] : [v] }, false);
  });
  $('activeChips').addEventListener('click', e => {
    const c = e.target.closest('[data-clear]'); if (!c) return;
    const k = c.dataset.clear;
    if (k === 'q') state.q = ''; else clearOne(k, c.dataset.v);
    if (k === 'model' || k === 'all') state.trim = [];
    go({}, false);
  });
  $('openFilters').addEventListener('click', openDrawer);
  drawer.addEventListener('click', e => {
    if (e.target.closest('[data-fclose]')) return closeDrawer();
    const more = e.target.closest('[data-more]');
    if (more) { const k = more.dataset.more; expanded.has(k) ? expanded.delete(k) : expanded.add(k); return renderDrawer(facets); }
    const o = e.target.closest('.fopts button');
    if (o) {
      const k = o.closest('.fopts').dataset.k, v = o.dataset.v;
      const on = state[k].includes(v);
      const patch = { [k]: on ? state[k].filter(x => x !== v) : state[k].concat(v) };
      if (k === 'model') patch.trim = [];
      o.setAttribute('aria-pressed', String(!on));
      go(patch, false);
    }
  });
  drawer.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.num) go({ [t.dataset.num]: t.value }, false);
    else if (t.dataset.bool) go({ [t.dataset.bool]: t.checked }, false);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
  $('fClear').addEventListener('click', () => { clearOne('all'); go({}, false); });
  $('prev').addEventListener('click', () => { state.page--; load(true); });
  $('next').addEventListener('click', () => { state.page++; load(true); });
  document.querySelectorAll('[data-quick]').forEach(a => a.addEventListener('click', () => go({ condition: a.dataset.quick })));

  const menu = $('menuBtn'), nav = $('nav');
  menu.addEventListener('click', () => { const open = nav.classList.toggle('open'); menu.setAttribute('aria-expanded', String(open)); });
  nav.addEventListener('click', e => { if (e.target.closest('a')) { nav.classList.remove('open'); menu.setAttribute('aria-expanded', 'false'); } });
  const trade = $('tradeText');
  if (trade) trade.href = sms('Hi Byron, I\'d like a number on my trade. It\'s a ');

  const fromLink = readUrl();
  syncControls();
  load(fromLink && !location.hash);
})();
