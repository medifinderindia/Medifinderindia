/* MediFinder India — Orders dashboard enhancement. Keeps the existing order data/actions intact. */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  let searchText = '', statusFilter = 'all', serviceFilter = 'all', sortMode = 'newest';
  let originalRender = null;
  const norm = v => String(v == null ? '' : v).toLowerCase().trim();
  function orderId(o) { return String(o.order_id || o.id || ''); }
  function orderStatus(o) {
    try { return norm(typeof window.getOrderDisplayStatus === 'function' ? getOrderDisplayStatus(o) : o.status); }
    catch (_) { return norm(o.status); }
  }
  function orderService(o) {
    const raw = norm(o.service_type || o.service || o.order_type || o.booking_type || o.category || '');
    if (o.is_prescription_order || raw.includes('prescription')) return 'prescription';
    if (/lab|test/.test(raw)) return 'lab';
    if (/nurse/.test(raw)) return 'nurse';
    if (/ambulance/.test(raw)) return 'ambulance';
    if (/checkup|check-up/.test(raw)) return 'checkup';
    if (/doctor|consult/.test(raw)) return 'doctor';
    return 'medicine';
  }
  function amount(o) {
    const n = Number(o.total_amount);
    if (Number.isFinite(n) && n > 0) return n;
    const parsed = Number(String(o.total_bill || '').replace(/[^0-9.]/g, ''));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  function timestamp(o) {
    try {
      if (typeof window.safeParseOrderDate === 'function') {
        const d = safeParseOrderDate(o); if (d && !isNaN(d.getTime())) return d.getTime();
      }
    } catch (_) {}
    const d = new Date(o.created_at || o.order_date || o.date || o.createdAt || 0);
    return isNaN(d.getTime()) ? 0 : d.getTime();
  }
  function ensureDashboard() {
    const page = $('#page-order'), screen = $('.premium-orders-screen', page);
    if (!page || !screen || $('#mf-orders-dashboard')) return;
    const title = $('.orders-title-row', screen);
    const dashboard = document.createElement('section');
    dashboard.id = 'mf-orders-dashboard';
    dashboard.className = 'mf-orders-dashboard';
    dashboard.innerHTML = '<div class="mf-orders-welcome"><small>YOUR MEDIFINDER ACTIVITY</small><strong>Order Dashboard</strong><span>Track every healthcare order in one place.</span></div><div class="mf-order-stats" aria-live="polite"><div class="mf-order-stat"><i class="fa-solid fa-box"></i><strong id="mf-order-total">0</strong><span>Total orders</span></div><div class="mf-order-stat"><i class="fa-solid fa-truck-fast"></i><strong id="mf-order-active">0</strong><span>In progress</span></div><div class="mf-order-stat"><i class="fa-solid fa-circle-check"></i><strong id="mf-order-delivered">0</strong><span>Delivered</span></div><div class="mf-order-stat"><i class="fa-solid fa-ban"></i><strong id="mf-order-cancelled">0</strong><span>Cancelled</span></div></div>';
    const tools = document.createElement('section');
    tools.className = 'mf-orders-tools';
    tools.innerHTML = '<label class="mf-orders-search"><i class="fa-solid fa-magnifying-glass"></i><input id="mf-order-search" type="search" placeholder="Search order ID, item or service" autocomplete="off" aria-label="Search orders"><i class="fa-solid fa-sliders"></i></label><div class="mf-orders-filters"><select id="mf-order-status" aria-label="Filter by status"><option value="all">All statuses</option><option value="pending">Pending</option><option value="accepted">Accepted</option><option value="packed">Packed</option><option value="shipped">Shipped / On the way</option><option value="delivered">Delivered</option><option value="cancelled">Cancelled</option></select><select id="mf-order-service" aria-label="Filter by service"><option value="all">All services</option><option value="medicine">Medicine</option><option value="prescription">Prescription</option><option value="lab">Lab test</option><option value="nurse">Nurse booking</option><option value="doctor">Doctor consultation</option><option value="checkup">Body checkup</option><option value="ambulance">Ambulance</option></select><select id="mf-order-sort" aria-label="Sort orders"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="high">Amount: high to low</option><option value="low">Amount: low to high</option></select><button type="button" id="mf-order-reset" class="mf-order-reset">Reset filters</button></div>';
    const results = document.createElement('div');
    results.className = 'mf-orders-results';
    results.innerHTML = '<span><strong id="mf-order-visible-count">0</strong> orders shown</span><span>Tap an order for details <i class="fa-solid fa-arrow-right"></i></span>';
    if (title) title.insertAdjacentElement('afterend', dashboard);
    dashboard.insertAdjacentElement('afterend', tools);
    tools.insertAdjacentElement('afterend', results);
    const input = $('#mf-order-search');
    input.addEventListener('input', () => { searchText = norm(input.value); applyFilters(); });
    $('#mf-order-status').addEventListener('change', e => { statusFilter = e.target.value; applyFilters(); });
    $('#mf-order-service').addEventListener('change', e => { serviceFilter = e.target.value; applyFilters(); });
    $('#mf-order-sort').addEventListener('change', e => { sortMode = e.target.value; applyFilters(); });
    $('#mf-order-reset').addEventListener('click', () => {
      searchText = ''; statusFilter = 'all'; serviceFilter = 'all'; sortMode = 'newest';
      $('#mf-order-search').value = ''; $('#mf-order-status').value = 'all'; $('#mf-order-service').value = 'all'; $('#mf-order-sort').value = 'newest';
      applyFilters();
    });
  }
  function refreshMeta() {
    const list = $('#order-list'); if (!list || typeof window.getUnifiedOrdersList !== 'function') return;
    let orders = [];
    try { orders = getUnifiedOrdersList() || []; } catch (_) { return; }
    const counts = { total: orders.length, active: 0, delivered: 0, cancelled: 0 };
    const meta = new Map();
    orders.forEach(o => {
      const status = orderStatus(o), service = orderService(o), id = orderId(o);
      if (status.includes('deliver')) counts.delivered++;
      else if (status.includes('cancel') || status.includes('reject')) counts.cancelled++;
      else counts.active++;
      meta.set(id, { status, service, date: timestamp(o), amount: amount(o), search: [id, o.items_text, o.merchant_name, o.service_type, o.service, o.total_bill].map(norm).join(' ') });
    });
    const put = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };
    put('mf-order-total', counts.total); put('mf-order-active', counts.active); put('mf-order-delivered', counts.delivered); put('mf-order-cancelled', counts.cancelled);
    $$('.single-order-card', list).forEach(card => {
      const id = card.id.replace(/^order-card-/, ''), m = meta.get(id);
      if (!m) return;
      card.dataset.mfStatus = m.status; card.dataset.mfService = m.service; card.dataset.mfDate = String(m.date); card.dataset.mfAmount = String(m.amount); card.dataset.mfSearch = m.search;
    });
    applyFilters();
  }
  function applyFilters() {
    const list = $('#order-list'); if (!list) return;
    const cards = $$('.single-order-card', list);
    cards.forEach(card => {
      const status = norm(card.dataset.mfStatus), service = norm(card.dataset.mfService), search = norm(card.dataset.mfSearch);
      const statusOk = statusFilter === 'all' || status.includes(statusFilter) || (statusFilter === 'shipped' && /ship|transit|out for delivery|broadcast/.test(status));
      const serviceOk = serviceFilter === 'all' || service === serviceFilter;
      const searchOk = !searchText || search.includes(searchText) || norm(card.textContent).includes(searchText);
      card.hidden = !(statusOk && serviceOk && searchOk);
    });
    const visible = cards.filter(c => !c.hidden);
    visible.sort((a, b) => {
      const dateA = Number(a.dataset.mfDate) || 0, dateB = Number(b.dataset.mfDate) || 0;
      const amountA = Number(a.dataset.mfAmount) || 0, amountB = Number(b.dataset.mfAmount) || 0;
      if (sortMode === 'oldest') return dateA - dateB;
      if (sortMode === 'high') return amountB - amountA;
      if (sortMode === 'low') return amountA - amountB;
      return dateB - dateA;
    }).forEach(c => list.appendChild(c));
    let empty = $('#mf-orders-filter-empty');
    if (!empty) {
      empty = document.createElement('div'); empty.id = 'mf-orders-filter-empty'; empty.className = 'mf-orders-empty-filter'; empty.innerHTML = '<i class="fa-solid fa-magnifying-glass"></i>No orders match these filters.<br><span>Try changing your search or reset the filters.</span>';
      list.appendChild(empty);
    }
    empty.hidden = visible.length > 0 || cards.length === 0;
    const count = $('#mf-order-visible-count'); if (count) count.textContent = String(visible.length);
  }
  function install() {
    ensureDashboard();
    if (typeof window.renderOrdersUI === 'function' && !window.renderOrdersUI.__mfEnhanced) {
      originalRender = window.renderOrdersUI;
      const enhanced = function () { const result = originalRender.apply(this, arguments); ensureDashboard(); refreshMeta(); return result; };
      enhanced.__mfEnhanced = true;
      window.renderOrdersUI = enhanced;
    }
    refreshMeta();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshMeta(); });
  window.addEventListener('pageshow', refreshMeta);
  // Existing details view is already created as a full-page route; enforce full-page presentation for tracking too.
})();