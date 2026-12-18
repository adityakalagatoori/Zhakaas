// SpareSetu supplier and dealer portal (D4).
// Vanilla ES module. Mounts into <main id="supplier-root">. Works with the API
// down by falling back to read-only data in web/data/*.json.

const API_BASE = (window.SPARESETU_API_BASE || '/api/v1').replace(/\/+$/, '');
const CONSENT_HEADERS = { 'X-Consent': 'true' };
const CONSENT_TEXT = 'I confirm this stock is mine to offer and may be shown to matching factories. [मैं पुष्टि करता हूँ]';
const STALE_DAYS = 7;
const SUPPLIER_ID_RE = /^S-[A-Za-z0-9-]{1,30}$/;
const STORE_KEY = 'sparesetu.supplierId';
const URGENCY = {
  line_down: { label: 'Line down', cls: 'badge-danger', rank: 0 },
  critical: { label: 'Critical', cls: 'badge-warn', rank: 1 },
  planned: { label: 'Planned', cls: 'badge-ok', rank: 2 },
};

class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields || {};
  }
}

// ---------- small DOM helpers (textContent only, no innerHTML from data) ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function setMessage(text, kind = 'ok') {
  const box = $('#live-message');
  box.hidden = !text;
  box.className = `alert alert-${kind === 'ok' ? 'ok' : kind}`;
  box.textContent = text || '';
}

// ---------- formatting and safety helpers ----------
export function maskPhone(value) {
  // Server already masks; we also enforce it client-side so no full number renders.
  if (value === null || value === undefined || value === '') return '';
  const digits = String(value).replace(/\D/g, '');
  if (digits.length < 3) return '••';
  return `•••••••${digits.slice(-2)}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function fmtCountdown(ms) {
  if (ms <= 0) return 'Expired';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}h ${pad(m)}m ${pad(s)}s` : `${pad(m)}:${pad(s)}`;
}

export function isStale(item, now = Date.now()) {
  const observed = Date.parse(item.observed_at || item.created_at || '');
  const expires = Date.parse(item.expires_at || '');
  if (!Number.isNaN(expires) && expires < now) return true;
  if (Number.isNaN(observed)) return false;
  return now - observed > STALE_DAYS * 86400000;
}

// ---------- API client with offline fallback ----------
const state = {
  supplierId: null,
  supplier: null,
  online: true,
  requests: [],
  stock: [],
  filter: 'all',
  timers: [],
};

async function api(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (networkErr) {
    throw new ApiError(0, 'network', 'The SpareSetu server is unreachable.');
  }
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty or non-JSON body */ }
  if (!res.ok) {
    const e = (data && data.error) || {};
    throw new ApiError(res.status, e.code || `http_${res.status}`, e.message || res.statusText || 'Request failed', e.fields);
  }
  return data;
}

// Read with fallback: if the API is down, use the generated snapshot (read-only).
async function readWithFallback(apiPath, staticFile, extract) {
  try {
    const data = await api('GET', apiPath);
    state.online = true;
    return extract ? extract(data) : data;
  } catch (err) {
    if (err.status !== 0) throw err;
    state.online = false;
    const res = await fetch(`data/${staticFile}`).catch(() => null);
    if (!res || !res.ok) throw new ApiError(0, 'offline', 'Offline and no local snapshot available.');
    const data = await res.json();
    return extract ? extract(data) : data;
  }
}

function listOf(data, key) {
  if (Array.isArray(data)) return data;
  return (data && Array.isArray(data[key])) ? data[key] : [];
}

async function loadSupplier(id) {
  return readWithFallback('/suppliers', 'suppliers.json', (d) =>
    listOf(d, 'suppliers').find((s) => s.id === id) || null);
}

async function loadRequests() {
  // Requests visible to this supplier: those matched/held to them or offered to them.
  const id = encodeURIComponent(state.supplierId);
  const [matched, held] = await Promise.all([
    readWithFallback(`/requests?supplier_id=${id}&status=matched`, 'requests.json', (d) => listOf(d, 'requests')),
    readWithFallback(`/requests?supplier_id=${id}&status=held`, 'requests.json', (d) => listOf(d, 'requests')),
  ]);
  const byId = new Map();
  for (const r of [...matched, ...held]) byId.set(r.id, r);
  return [...byId.values()].filter((r) => isVisibleTo(r, state.supplierId));
}

function isVisibleTo(r, supplierId) {
  if (r.assigned_supplier_id === supplierId) return true;
  if (Array.isArray(r.offers)) return r.offers.some((o) => o.supplier_id === supplierId);
  return true; // server already filtered by supplier_id when offers are not embedded
}

async function loadStock() {
  return readWithFallback(`/stock?supplier_id=${encodeURIComponent(state.supplierId)}`, 'stock.json', (d) =>
    listOf(d, 'stock').filter((s) => s.supplier_id === state.supplierId));
}

// ---------- rendering helpers ----------
function renderHeader() {
  const s = state.supplier;
  $('#supplier-name').textContent = s ? s.name : `Supplier ${state.supplierId}`;
  const meta = $('#supplier-meta');
  meta.hidden = !s;
  if (s) meta.textContent = `${s.kind.replace('_', ' ')} · ${s.cluster_id || 'cluster unknown'}`;

  const verified = $('#verified-badge');
  verified.hidden = !(s && s.verified);

  const phone = $('#phone-mask');
  phone.hidden = !(s && s.contact_phone);
  phone.textContent = s && s.contact_phone ? `Phone ${maskPhone(s.contact_phone)}` : '';

  const banner = $('#global-banner');
  const notes = [];
  if (s && !s.verified) notes.push('Unverified supplier: factories see a warning and your offers rank lower until verification.');
  if (!state.online) notes.push('Offline snapshot: you are viewing saved data. Actions are disabled until the server is back.');
  banner.hidden = notes.length === 0;
  banner.textContent = notes.join(' ');
  banner.className = `alert ${state.online ? 'alert-warn' : 'alert-error'}`;
}

function setOnlineActions(enabled) {
  $$('button[data-action], #stock-form button, #import-form button, #health-body button').forEach((b) => {
    b.disabled = !enabled;
  });
}

// ---------- Screen 1: stock entry ----------
function clearFieldErrors(form) {
  $$('[data-error-for]', form).forEach((n) => { n.textContent = ''; });
  $$('.input, .select, .textarea', form).forEach((n) => n.removeAttribute('aria-invalid'));
}

function showFieldErrors(form, fields) {
  for (const [name, msg] of Object.entries(fields || {})) {
    const input = form.elements[name];
    if (input) input.setAttribute('aria-invalid', 'true');
    const slot = $(`[data-error-for="${name}"]`, form);
    if (slot) slot.textContent = String(msg);
  }
}

function validateStockForm(form) {
  const fd = new FormData(form);
  const errors = {};
  const name = (fd.get('raw_name') || '').trim();
  if (!name) errors.raw_name = 'Enter the part name.';
  else if (name.length > 120) errors.raw_name = 'Keep it under 120 characters.';
  const qtyRaw = (fd.get('qty') || '').trim();
  if (qtyRaw !== '') {
    const q = Number(qtyRaw);
    if (!Number.isInteger(q) || q < 0 || q > 100000) errors.qty = 'Whole number from 0 to 100000, or leave blank if unknown.';
  }
  const exp = fd.get('expires_at');
  if (!exp) errors.expires_at = 'Pick an expiry date.';
  else if (Date.parse(exp) < Date.parse(new Date().toISOString().slice(0, 10))) errors.expires_at = 'Expiry date is in the past.';
  return { errors, values: { name, qtyRaw, exp, fd } };
}

// Stock entry and import need explicit consent (API header X-Consent). The box is added to each form.
function ensureSupplierConsent(form) {
  if (!form || form.querySelector('[data-consent-box]')) return;
  const wrap = el('div', { class: 'consent-field' });
  const box = el('input', { type: 'checkbox', name: 'consent', 'data-consent-box': true });
  const note = el('p', { class: 'alert alert-danger', role: 'alert', 'data-consent-error': true, hidden: true });
  box.addEventListener('change', () => { note.hidden = true; });
  wrap.append(el('label', {}, [box, ' ', el('span', { text: CONSENT_TEXT })]), note);
  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.before(wrap);
  else form.append(wrap);
}

function requireSupplierConsent(form) {
  const box = form.querySelector('[data-consent-box]');
  if (!box || box.checked) return true;
  const note = form.querySelector('[data-consent-error]');
  note.textContent = 'Please tick the consent box before saving. [सहमति बॉक्स चुनें]';
  note.hidden = false;
  box.focus();
  return false;
}

async function submitStock(ev) {
  ev.preventDefault();
  const form = ev.currentTarget;
  clearFieldErrors(form);
  if (!requireSupplierConsent(form)) return;
  if (!state.online) return setMessage('Offline: stock cannot be saved right now.', 'error');
  const { errors, values } = validateStockForm(form);
  if (Object.keys(errors).length) {
    showFieldErrors(form, errors);
    return;
  }
  const payload = {
    supplier_id: state.supplierId,
    raw_name: values.name,
    part_number_raw: (values.fd.get('part_number_raw') || '').trim() || undefined,
    qty: values.qtyRaw === '' ? null : Number(values.qtyRaw),
    qty_raw: values.qtyRaw,
    unit_raw: values.fd.get('unit_raw'),
    expires_at: `${values.exp}T23:59:59Z`,
    source: 'app',
  };
  try {
    await api('POST', '/stock', payload, CONSENT_HEADERS);
    form.reset();
    setMessage('Stock added. It is now visible to nearby factories after matching.', 'ok');
    await refreshHealth();
  } catch (err) {
    handleApiError(err, form);
  }
}

function renderReportList(tbody, items) {
  tbody.replaceChildren(...items.map((r) => el('tr', {}, [
    el('td', { text: r.row ?? r.line ?? '—' }),
    el('td', { text: r.text ?? r.raw ?? '' }),
    el('td', { text: r.reason ?? r.error ?? 'Rejected' }),
  ])));
}

function count(v) {
  return Array.isArray(v) ? v.length : (Number.isFinite(Number(v)) ? Number(v) : 0);
}

export function renderIngestReport(report) {
  const r = report || {};
  $('#rep-accepted').textContent = count(r.accepted);
  $('#rep-rejected').textContent = count(r.rejected);
  $('#rep-duplicates').textContent = count(r.duplicates_merged ?? r.duplicates);
  $('#rep-ranges').textContent = count(r.ranges_resolved ?? r.ranges);
  const rejected = Array.isArray(r.rejected) ? r.rejected : [];
  const table = $('#rep-rejected-table');
  table.hidden = rejected.length === 0;
  renderReportList($('tbody', table), rejected);
  $('#import-report').hidden = false;
}

async function submitImport(ev) {
  ev.preventDefault();
  const form = ev.currentTarget;
  clearFieldErrors(form);
  const fd = new FormData(form);
  const text = (fd.get('text') || '').trim();
  if (!text) return showFieldErrors(form, { text: 'Paste at least one row.' });
  if (text.length > 60000) return showFieldErrors(form, { text: 'Too long. Import in batches under 60 KB.' });
  if (!requireSupplierConsent(form)) return;
  if (!state.online) return setMessage('Offline: import is unavailable.', 'error');
  const submit = $('button[type="submit"]', form);
  submit.disabled = true;
  try {
    const report = await api('POST', '/stock/import', {
      supplier_id: state.supplierId,
      source: fd.get('source'),
      text,
    }, CONSENT_HEADERS);
    renderIngestReport(report);
    setMessage('Import finished. Review rejected rows below.', 'ok');
    await refreshHealth();
  } catch (err) {
    handleApiError(err, form);
  } finally {
    submit.disabled = false;
  }
}

// ---------- Screen 2: incoming requests ----------
function requestRow(r) {
  const offer = Array.isArray(r.offers) ? r.offers.find((o) => o.supplier_id === state.supplierId) : null;
  const distance = offer?.distance_km ?? r.distance_km;
  const urgency = URGENCY[r.urgency] || { label: r.urgency || 'Unknown', cls: 'badge-muted', rank: 9 };
  const isHeld = r.status === 'held';
  const holdMs = r.hold_expires_at ? Date.parse(r.hold_expires_at) - Date.now() : null;

  const countdown = el('span', { class: 'countdown', 'aria-live': 'off', 'data-hold': r.hold_expires_at || '' },
    holdMs === null ? 'No hold yet' : fmtCountdown(holdMs));

  const acceptLabel = isHeld ? 'Confirm accept' : 'Accept (take hold)';
  const acceptTo = isHeld ? 'accepted' : 'held';

  const actions = el('div', { class: 'row' }, [
    el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-action': 'accept', 'data-to': acceptTo, 'data-id': r.id }, acceptLabel),
    el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-action': 'decline', 'data-to': 'open', 'data-id': r.id }, 'Decline'),
    el('button', { type: 'button', class: 'btn btn-danger btn-sm', 'data-action': 'cannot', 'data-to': 'dispatch_failed', 'data-id': r.id }, 'Cannot dispatch'),
  ]);

  return el('article', { class: 'card', 'data-request-id': r.id, 'data-status': r.status }, [
    el('header', { class: 'row' }, [
      el('h3', { text: r.part_query || r.part_id || 'Unnamed part' }),
      el('span', { class: `badge ${urgency.cls}`, text: urgency.label }),
    ]),
    el('dl', { class: 'stat-grid' }, [
      el('div', {}, [el('dt', { text: 'Qty needed' }), el('dd', { text: r.qty_needed ?? '—' })]),
      el('div', {}, [el('dt', { text: 'Distance' }), el('dd', { text: distance != null ? `${Number(distance).toFixed(1)} km` : '—' })]),
      el('div', {}, [el('dt', { text: 'Status' }), el('dd', { text: r.status })]),
      el('div', {}, [el('dt', { text: 'Hold ends in' }), el('dd', {}, [countdown])]),
    ]),
    actions,
  ]);
}

function renderRequests() {
  const list = $('#requests-list');
  const sorted = [...state.requests].sort((a, b) =>
    (URGENCY[a.urgency]?.rank ?? 9) - (URGENCY[b.urgency]?.rank ?? 9));
  list.replaceChildren(...sorted.map(requestRow));
  $('#requests-empty').hidden = sorted.length > 0;
  $('#requests-count').textContent = String(sorted.length);
  startCountdowns();
}

function startCountdowns() {
  state.timers.forEach(clearInterval);
  state.timers = [];
  const tick = () => {
    $$('.countdown[data-hold]').forEach((node) => {
      const iso = node.getAttribute('data-hold');
      if (!iso) return;
      const ms = Date.parse(iso) - Date.now();
      node.textContent = fmtCountdown(ms);
      if (ms <= 0) {
        const card = node.closest('[data-request-id]');
        if (card && !card.dataset.expiredNotified) {
          card.dataset.expiredNotified = '1';
          setMessage('A hold ran out. Refreshing your queue.', 'warn');
          refreshRequests();
        }
      }
    });
  };
  tick();
  state.timers.push(setInterval(tick, 1000));
}

async function refreshRequests() {
  try {
    state.requests = await loadRequests();
    renderRequests();
    setOnlineActions(state.online);
  } catch (err) {
    handleApiError(err);
  }
}

async function transitionRequest(btn) {
  const id = btn.dataset.id;
  const to = btn.dataset.to;
  const action = btn.dataset.action;
  const note = { accept: 'accepted by supplier', decline: 'declined by supplier', cannot: 'supplier cannot dispatch' }[action];
  if (action === 'cannot' && !window.confirm('Mark this request as not dispatchable? It will go to the next supplier.')) return;
  if (!state.online) return setMessage('Offline: actions are disabled.', 'error');
  btn.disabled = true;
  try {
    await api('POST', `/requests/${encodeURIComponent(id)}/transition`, {
      to,
      actor: state.supplierId,
      note,
    });
    setMessage(`Request ${id} updated.`, 'ok');
    await refreshRequests();
  } catch (err) {
    if (err.status === 409) {
      // Someone else changed it (another supplier, expiry or a factory cancel). Reload this item.
      await reloadItem(id);
      setMessage(`This request changed while you were looking at it (${err.message}). It has been reloaded.`, 'warn');
    } else {
      handleApiError(err);
    }
  } finally {
    btn.disabled = false;
  }
}

async function reloadItem(id) {
  try {
    const fresh = await api('GET', `/requests/${encodeURIComponent(id)}`);
    const idx = state.requests.findIndex((r) => r.id === id);
    if (fresh && fresh.status !== 'matched' && fresh.status !== 'held') {
      if (idx >= 0) state.requests.splice(idx, 1);
    } else if (idx >= 0) {
      state.requests[idx] = { ...state.requests[idx], ...fresh };
    }
    renderRequests();
  } catch (_) {
    await refreshRequests();
  }
}

// ---------- Screen 3: listing health ----------
function healthRow(item) {
  const stale = isStale(item);
  const unmatched = !item.part_id;
  const status = [];
  if (stale) status.push(el('span', { class: 'badge badge-warn', text: 'Stale' }));
  if (unmatched) status.push(el('span', { class: 'badge badge-muted', text: 'Unmatched' }));
  if (!stale && !unmatched) status.push(el('span', { class: 'badge badge-ok', text: 'Healthy' }));

  return el('tr', { 'data-stock-id': item.id, 'data-stale': stale ? '1' : '0', 'data-unmatched': unmatched ? '1' : '0' }, [
    el('td', {}, [
      el('div', { text: item.raw_name }),
      el('small', { class: 'muted', text: item.part_number_raw || '' }),
    ]),
    el('td', { text: item.qty ?? item.qty_raw ?? 'Unknown' }),
    el('td', { text: fmtDate(item.expires_at) }),
    el('td', { text: fmtDate(item.observed_at) }),
    el('td', {}, status),
    el('td', {}, [
      el('div', { class: 'row' }, [
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-action': 'confirm', 'data-id': item.id }, 'Still in stock'),
        el('button', { type: 'button', class: 'btn btn-danger btn-sm', 'data-action': 'remove', 'data-id': item.id }, 'Remove'),
      ]),
    ]),
  ]);
}

function renderHealth() {
  const filtered = state.stock.filter((s) => {
    if (state.filter === 'stale') return isStale(s);
    if (state.filter === 'unmatched') return !s.part_id;
    return true;
  });
  $('#health-body').replaceChildren(...filtered.map(healthRow));
  $('#health-empty').hidden = state.stock.length > 0;
  const problems = state.stock.filter((s) => isStale(s) || !s.part_id).length;
  $('#health-count').textContent = String(problems);
  $$('[data-filter]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === state.filter)));
}

async function refreshHealth() {
  try {
    state.stock = await loadStock();
    renderHealth();
  } catch (err) {
    handleApiError(err);
  }
}

async function listingAction(btn) {
  const id = btn.dataset.id;
  const action = btn.dataset.action;
  if (!state.online) return setMessage('Offline: actions are disabled.', 'error');
  if (action === 'remove' && !window.confirm('Remove this listing from SpareSetu?')) return;
  btn.disabled = true;
  try {
    if (action === 'confirm') {
      await api('POST', `/stock/${encodeURIComponent(id)}/confirm`, { actor: state.supplierId, supplier_id: state.supplierId });
      setMessage('Thanks. The listing is confirmed and no longer stale.', 'ok');
    } else {
      await api('DELETE', `/stock/${encodeURIComponent(id)}?supplier_id=${encodeURIComponent(state.supplierId)}`);
      setMessage('Listing removed.', 'ok');
    }
    await refreshHealth();
  } catch (err) {
    if (err.status === 409) {
      await refreshHealth();
      setMessage(`This listing changed elsewhere (${err.message}). It has been reloaded.`, 'warn');
    } else {
      handleApiError(err);
    }
  } finally {
    btn.disabled = false;
  }
}

// ---------- errors ----------
function handleApiError(err, form) {
  if (form) showFieldErrors(form, err.fields);
  if (err.status === 0) {
    state.online = false;
    renderHeader();
    setMessage('Cannot reach SpareSetu right now. Your entry was not saved.', 'error');
    return;
  }
  if (err.status === 400 || err.status === 422) return setMessage(err.message || 'Please check the highlighted fields.', 'error');
  if (err.status === 404) return setMessage('Not found. It may have been removed.', 'error');
  if (err.status === 413) return setMessage('Too large. Split the paste into smaller batches.', 'error');
  if (err.status === 429) return setMessage('Too many requests. Wait a moment and try again.', 'warn');
  setMessage(err.message || 'Something went wrong. Try again.', 'error');
}

// ---------- tabs ----------
function showTab(name) {
  const names = ['stock', 'requests', 'health'];
  if (!names.includes(name)) name = 'stock';
  for (const n of names) {
    const tab = $(`#tab-${n}`);
    const panel = $(`#screen-${n}`);
    const active = n === name;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
  }
  if (name === 'requests') refreshRequests();
  if (name === 'health') refreshHealth();
}

function onTabKey(ev) {
  const tabs = ['stock', 'requests', 'health'];
  const current = tabs.findIndex((t) => $(`#tab-${t}`) === document.activeElement);
  if (current < 0) return;
  let next = null;
  if (ev.key === 'ArrowRight') next = (current + 1) % tabs.length;
  if (ev.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
  if (next === null) return;
  ev.preventDefault();
  $(`#tab-${tabs[next]}`).focus();
  showTab(tabs[next]);
}

// ---------- setup and boot ----------
async function openPortal(id) {
  if (!SUPPLIER_ID_RE.test(id)) {
    const slot = $('[data-error-for="supplier_id"]');
    slot.textContent = 'Use the format S-001.';
    return false;
  }
  state.supplierId = id;
  localStorage.setItem(STORE_KEY, id);
  $('#setup').hidden = true;
  $('#supplier-tabs').hidden = false;
  try {
    state.supplier = await loadSupplier(id);
    if (!state.supplier) setMessage(`Supplier ${id} was not found. Check the ID with your SpareSetu contact.`, 'warn');
  } catch (err) {
    handleApiError(err);
  }
  renderHeader();
  setOnlineActions(state.online);
  showTab('stock');
  refreshHealth();
  return true;
}

function bind(root) {
  $('#setup-form', root).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const id = new FormData(ev.currentTarget).get('supplier_id').trim();
    await openPortal(id);
  });
  ensureSupplierConsent($('#stock-form', root));
  ensureSupplierConsent($('#import-form', root));
  $('#stock-form', root).addEventListener('submit', submitStock);
  $('#import-form', root).addEventListener('submit', submitImport);
  $('#requests-refresh', root).addEventListener('click', refreshRequests);
  $('#health-refresh', root).addEventListener('click', refreshHealth);
  $('#supplier-tabs', root).addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-tab]');
    if (t) showTab(t.dataset.tab);
  });
  $('#supplier-tabs', root).addEventListener('keydown', onTabKey);
  $('#screen-requests', root).addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (btn && ['accept', 'decline', 'cannot'].includes(btn.dataset.action)) transitionRequest(btn);
  });
  $('#health-body', root).addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (btn) listingAction(btn);
  });
  $$('[data-filter]', root).forEach((b) => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    renderHealth();
  }));
  // Keep countdowns honest when the tab was in the background.
  if (!visibilityBound) {
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.supplierId) refreshRequests();
    });
  }
}

let visibilityBound = false; // bind() runs on every visit; the document listener must be added once

// Roots already bound. The router injects a fresh #supplier-root on every visit, so this is per element.
const mountedRoots = new WeakSet();

// Mounts the supplier portal into `root` (default #supplier-root). Called by the router as mountSupplier(root).
export async function mountSupplier(root = document.getElementById('supplier-root')) {
  if (!root || mountedRoots.has(root)) return;
  mountedRoots.add(root);
  bind(root);
  const saved = localStorage.getItem(STORE_KEY);
  if (saved && SUPPLIER_ID_RE.test(saved)) {
    await openPortal(saved);
  } else {
    $('#setup', root).hidden = false;
  }
}

export const mount = mountSupplier;

// Standalone page (supplier.html): mount on load. The router imports this module before the view exists.
if (document.getElementById('supplier-root')) {
  mountSupplier(document.getElementById('supplier-root'));
}
