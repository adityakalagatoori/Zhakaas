/* SpareSetu ops console (D5). Vanilla ES module.
 * Data: /api/v1/metrics/ops and /api/v1/metrics/quality when the API is up;
 * otherwise web/data/requests.json (and optional stock/factories/clusters snapshots) computed locally.
 * Charts: window.SpareSetuCharts from js/charts.js. Router and ops.html both load charts.js first.
 * Entry point: mountOps(root). Returns a teardown function.
 */
let Charts = window.SpareSetuCharts; // set by charts.js; re-read in mountOps
const API = '/api/v1';
const DAY = 864e5;
const POLL_MS = 60000;

// Assumptions behind the INR and hours-avoided figures. Shown in the page footnote.
const BASELINE_HOURS = 72;          // typical manual sourcing lead time without SpareSetu
const DEFAULT_RATE_INR_PER_HOUR = 50000;

const STAGES = ['open', 'matched', 'held', 'accepted', 'dispatched', 'delivered', 'closed'];
const STAGE_LABEL = {
  open: 'Open', matched: 'Matched', held: 'Held', accepted: 'Accepted',
  dispatched: 'Dispatched', delivered: 'Delivered', closed: 'Closed'
};
const TERMINAL = new Set(['delivered', 'closed', 'cancelled']);
const CATEGORY_COLORS = {
  bearing: '#6d28d9', belt: '#b45309', sensor: '#a78bfa', valve: '#b91c1c',
  motor: '#d97706', gearbox: '#c4b5fd', seal: '#4c1d95', other: '#5b4e7a'
};
const CATEGORY_RULES = [
  ['bearing', ['bearing', 'बेयरिंग', 'बियरिंग', 'brg']],
  ['belt', ['belt', 'बेल्ट', 'v-belt']],
  ['sensor', ['sensor', 'सेंसर', 'proximity']],
  ['valve', ['valve', 'वाल्व', 'solenoid']],
  ['motor', ['motor', 'मोटर']],
  ['gearbox', ['gearbox', 'gear box', 'गियर']],
  ['seal', ['seal', 'सील', 'gasket', 'o-ring']]
];

const state = {
  days: 30,
  rows: [],          // normalised requests (deduplicated)
  rawCount: 0,
  dropped: 0,        // rows with unreadable timestamps
  dups: 0,           // duplicate requests (same idempotency key)
  ops: null,         // /metrics/ops payload or null
  quality: null,     // /metrics/quality payload or null
  stock: null,       // optional stock snapshot
  factories: {},
  clusters: {},
  parts: {},         // part catalogue keyed by part id (data/parts.json)
  anchor: Date.now(),
  reqSource: 'none',
  lastUpdated: null,
  sort: { key: 'created', dir: -1 },
  q: '',
  status: 'all',
  timer: null
};

// Scope of the mounted view: the route root element, or the document on the standalone ops.html page.
let scope = document;
const $ = (sel) => scope.querySelector(sel);

function pageRoot() {
  return scope.id === 'ops-root' ? scope : (scope.querySelector('#ops-root') || document.getElementById('ops-root'));
}

/* ---------- small helpers ---------- */

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toMs(x) {
  if (!x) return null;
  const t = Date.parse(x);
  return Number.isNaN(t) ? null : t;
}
function num(x) {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}
function pick(obj, keys, fallback) {
  for (const k of keys) {
    const n = num(obj && obj[k]);
    if (n !== null) return n;
  }
  return fallback;
}
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function sum(arr) {
  return arr.reduce((a, b) => a + b, 0);
}
function fmtNum(n, d = 0) {
  if (n == null || !Number.isFinite(n)) return '–';
  return n.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: 0 });
}
function fmtInr(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e7) return '₹' + (n / 1e7).toFixed(2) + ' Cr';
  if (a >= 1e5) return '₹' + (n / 1e5).toFixed(2) + ' L';
  return '₹' + Math.round(n).toLocaleString('en-IN');
}
function fmtHours(h) {
  return h == null ? '–' : fmtNum(h, 1) + ' h';
}
function startOfUtcDay(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}
function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}
function dayList() {
  const out = [];
  const s = startOfUtcDay(state.anchor);
  for (let i = state.days - 1; i >= 0; i--) out.push(dayKey(s - i * DAY));
  return out;
}
function pickList(raw, keys = ['items', 'data']) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    for (const k of keys) if (Array.isArray(raw[k])) return raw[k];
  }
  return null;
}
function indexBy(list, key = 'id') {
  const map = {};
  (list || []).forEach((x) => { if (x && x[key] != null) map[x[key]] = x; });
  return map;
}
// Category for a request. The catalogue entry for part_id wins; the free-text keyword guess is used
// only when part_id is missing or not in the catalogue.
function categoryFor(partId, explicit, part) {
  const entry = partId != null ? state.parts[partId] : null;
  if (entry) {
    const c = String(entry.category || '').toLowerCase();
    return CATEGORY_COLORS[c] ? c : 'other';
  }
  return categoryOf(explicit, part);
}
function categoryOf(explicit, part) {
  const e = String(explicit || '').toLowerCase();
  if (CATEGORY_COLORS[e]) return e;
  const p = String(part || '').toLowerCase();
  for (const [name, words] of CATEGORY_RULES) {
    if (words.some((w) => p.includes(w))) return name;
  }
  return 'other';
}
function normTerm(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
}
function reached(r, stage) {
  if (r.history.some((h) => h.to === stage)) return true;
  const i = STAGES.indexOf(stage);
  const j = STAGES.indexOf(r.status);
  return i >= 0 && j >= 0 && j >= i;
}
function isStale(s) {
  const exp = toMs(s && s.expires_at);
  return exp != null && exp < state.anchor;
}
function rateFor(factoryId) {
  const f = state.factories[factoryId];
  return num(f && f.downtime_cost_per_hour_inr) ?? DEFAULT_RATE_INR_PER_HOUR;
}
function clusterName(id) {
  if (id === 'unassigned') return 'Unassigned';
  return (state.clusters[id] && state.clusters[id].name) || id;
}
function factoryName(id) {
  return (state.factories[id] && state.factories[id].name) || id || '–';
}

/* ---------- data loading ---------- */

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctl.signal });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.error ? null : data;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function loadAux() {
  // Live API first; the web/data snapshot is read only when the API is down or returns nothing.
  const [factories, clusters, parts, apiStock] = await Promise.all([
    listFromApi(`${API}/factories`, 'data/factories.json', ['factories', 'items']),
    listFromApi(`${API}/clusters`, 'data/clusters.json', ['clusters', 'items']),
    listFromApi(`${API}/parts`, 'data/parts.json', ['parts', 'items']),
    fetchApiStock()
  ]);
  state.factories = indexBy(factories);
  state.clusters = indexBy(clusters);
  state.parts = indexBy(parts);
  state.stock = apiStock;
  if (!state.stock) {
    const s = await getJson('data/stock.json');
    state.stock = pickList(s, ['stock', 'stock_items', 'items']);
  }
}

async function listFromApi(apiUrl, fileUrl, keys) {
  const fromApi = pickList(await getJson(apiUrl), keys);
  if (fromApi && fromApi.length) return fromApi;
  return pickList(await getJson(fileUrl), keys) || [];
}

// GET /api/v1/stock needs a supplier_id, so list suppliers first and fetch each one's stock.
// Returns null when the API is unreachable or no stock could be read.
async function fetchApiStock() {
  const sup = await getJson(`${API}/suppliers`);
  const suppliers = pickList(sup, ['suppliers', 'items']);
  if (!suppliers || !suppliers.length) return null;
  const parts = await Promise.all(suppliers.map((x) =>
    x && x.id ? getJson(`${API}/stock?supplier_id=${encodeURIComponent(x.id)}`) : null));
  const rows = [];
  parts.forEach((p) => { const list = pickList(p, ['stock', 'items']); if (list) rows.push(...list); });
  return rows.length ? rows : null;
}

function normalize(list) {
  const rows = [];
  const seen = new Set();
  let dropped = 0;
  let dups = 0;
  for (const r of list) {
    if (!r || typeof r !== 'object') { dropped++; continue; }
    const created = toMs(r.created_at);
    if (created == null) { dropped++; continue; }
    const updated = toMs(r.updated_at) ?? created;
    const history = (Array.isArray(r.history) ? r.history : [])
      .map((h) => ({ at: toMs(h && h.at), from: h && h.from, to: h && h.to }))
      .filter((h) => h.at != null && h.to)
      .sort((a, b) => a.at - b.at);
    const status = String(r.status || 'open');
    const deliveredEv = history.find((h) => h.to === 'delivered');
    const deliveredAt = deliveredEv ? deliveredEv.at : (['delivered', 'closed'].includes(status) ? updated : null);
    const factoryId = String(r.factory_id || '');
    const part = String(r.part_query || '').replace(/\s+/g, ' ').trim();
    const key = r.idempotency_key ? 'k:' + r.idempotency_key : 'f:' + factoryId + '|' + part.toLowerCase() + '|' + created;
    if (seen.has(key)) { dups++; continue; }
    seen.add(key);
    const clusterId = String(r.cluster_id || (state.factories[factoryId] && state.factories[factoryId].cluster_id) || 'unassigned');
    rows.push({
      id: String(r.id || ''),
      factoryId,
      clusterId,
      part,
      partId: r.part_id || null,
      category: categoryFor(r.part_id, r.category || r.part_category, part),
      urgency: String(r.urgency || 'planned'),
      status,
      created,
      updated,
      deliveredAt,
      history
    });
  }
  return { rows, dropped, dups };
}

function computeAnchor(rows) {
  let max = null;
  rows.forEach((r) => {
    [r.created, r.updated, r.deliveredAt].forEach((t) => {
      if (t != null && (max == null || t > max)) max = t;
    });
  });
  return max ?? Date.now();
}

async function refresh() {
  const root = pageRoot();
  if (!root) return;
  root.setAttribute('aria-busy', 'true');
  try {
    const days = state.days;
    const [ops, quality, apiList] = await Promise.all([
      getJson(`${API}/metrics/ops?days=${days}`),
      getJson(`${API}/metrics/quality?days=${days}`),
      getJson(`${API}/requests`)
    ]);
    let list = pickList(apiList, ['requests', 'items', 'data']);
    state.reqSource = list ? 'api' : 'none';
    if (!list) {
      list = pickList(await getJson('data/requests.json'), ['requests', 'items', 'data']);
      state.reqSource = list ? 'file' : 'none';
    }
    state.ops = ops;
    state.quality = quality;
    state.rawCount = list ? list.length : 0;
    const norm = normalize(list || []);
    state.rows = norm.rows;
    state.dropped = norm.dropped;
    state.dups = norm.dups;
    state.anchor = computeAnchor(state.rows);
    state.lastUpdated = new Date();
    renderAll();
    notice('');
  } catch (err) {
    notice('Could not refresh the console. Showing the last loaded data. (' + (err && err.message ? err.message : 'unknown error') + ')');
  } finally {
    root.setAttribute('aria-busy', 'false');
  }
}

/* ---------- metrics ---------- */

function windowRows() {
  const start = startOfUtcDay(state.anchor) - (state.days - 1) * DAY;
  return state.rows.filter((r) => r.created >= start);
}

function dailyCounts(rows, days, tsOf) {
  const idx = new Map(days.map((d, i) => [d, i]));
  const out = new Array(days.length).fill(0);
  rows.forEach((r) => {
    const t = tsOf(r);
    if (t == null) return;
    const i = idx.get(dayKey(t));
    if (i !== undefined) out[i]++;
  });
  return out;
}

function computeKpis(win, days) {
  const opsLive = state.ops || {};
  const nonCancelled = win.filter((r) => r.status !== 'cancelled');
  const delivered = win.filter((r) => r.deliveredAt != null);
  const hours = delivered.map((r) => (r.deliveredAt - r.created) / 36e5).filter((h) => h >= 0);
  const today = dayKey(state.anchor);
  const hoursAvoided = delivered.reduce((a, r) => a + Math.max(0, BASELINE_HOURS - (r.deliveredAt - r.created) / 36e5), 0);
  const inrAvoided = delivered.reduce((a, r) => a + Math.max(0, BASELINE_HOURS - (r.deliveredAt - r.created) / 36e5) * rateFor(r.factoryId), 0);
  const localStale = state.stock ? state.stock.filter(isStale).length : null;
  const local = {
    open: win.filter((r) => !TERMINAL.has(r.status)).length,
    held: win.filter((r) => r.status === 'held').length,
    deliveredToday: state.rows.filter((r) => r.deliveredAt != null && dayKey(r.deliveredAt) === today).length,
    medianHours: median(hours),
    matchRate: nonCancelled.length ? nonCancelled.filter((r) => reached(r, 'matched')).length / nonCancelled.length : null,
    hoursAvoided,
    inrAvoided,
    stale: localStale
  };
  let matchRate = pick(opsLive, ['match_rate', 'matchRate'], null);
  if (matchRate != null && matchRate > 1) matchRate = matchRate / 100;
  if (matchRate == null) matchRate = local.matchRate;

  const kpi = {
    open: pick(opsLive, ['open', 'open_requests'], local.open),
    held: pick(opsLive, ['held', 'held_requests'], local.held),
    deliveredToday: pick(opsLive, ['delivered_today', 'deliveredToday'], local.deliveredToday),
    medianHours: pick(opsLive, ['median_request_to_delivery_hours', 'median_hours', 'medianHours'], local.medianHours),
    matchRate,
    inrAvoided: pick(opsLive, ['downtime_inr_avoided', 'downtimeInrAvoided'], local.inrAvoided),
    hoursAvoided: pick(opsLive, ['downtime_hours_avoided', 'downtimeHoursAvoided'], local.hoursAvoided),
    stale: pick(opsLive, ['stale_listing_count', 'stale_listings'], local.stale)
  };
  const createdDaily = dailyCounts(win, days, (r) => r.created);
  const deliveredDaily = dailyCounts(state.rows, days, (r) => r.deliveredAt);
  return { kpi, createdDaily, deliveredDaily, scope: state.ops ? 'Live metrics' : 'Computed locally' };
}

/* ---------- rendering ---------- */

function renderMeta() {
  const pill = $('#source-pill');
  let text, tone;
  if (state.ops) { text = 'Live API · /metrics'; tone = 'ok'; }
  else if (state.reqSource === 'file') { text = 'Offline snapshot · data/requests.json'; tone = 'warn'; }
  else { text = 'No data loaded'; tone = 'bad'; }
  pill.textContent = text;
  pill.className = 'pill tone-' + tone;
  $('#last-updated').textContent = state.lastUpdated
    ? 'Updated ' + state.lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
    : '';
  $('#scope-note').textContent = 'Window: last ' + state.days + ' days to ' + dayKey(state.anchor) + ' (UTC)';
}

function notice(msg) {
  const n = $('#ops-notice');
  n.textContent = msg;
  n.hidden = !msg;
}

const KPI_DEFS = [
  { id: 'open', label: 'Open requests', value: (k) => fmtNum(k.open), sub: (k, c) => 'of ' + fmtNum(c.win) + ' in window', spark: 'created', tone: 'violet' },
  { id: 'held', label: 'Held', value: (k) => fmtNum(k.held), sub: () => 'supplier hold active', tone: 'amber' },
  { id: 'delivered', label: 'Delivered today', value: (k) => fmtNum(k.deliveredToday), sub: (k, c) => 'on ' + c.today, spark: 'delivered', tone: 'violet' },
  { id: 'median', label: 'Median request to delivery', value: (k) => fmtHours(k.medianHours), sub: () => 'hours, delivered requests', tone: 'muted' },
  { id: 'match', label: 'Match rate', value: (k) => k.matchRate == null ? '–' : fmtNum(k.matchRate * 100, 1) + '%', sub: () => 'requests reaching matched', tone: 'violet' },
  { id: 'inr', label: 'Downtime avoided', value: (k) => fmtInr(k.inrAvoided), sub: (k) => fmtNum(k.hoursAvoided, 0) + ' line-hours vs 72 h baseline', tone: 'violet' },
  { id: 'stale', label: 'Stale listings', value: (k) => k.stale == null ? '–' : fmtNum(k.stale), sub: () => 'past expiry, need refresh', tone: 'red' }
];

function renderKpis(res, win) {
  const ctx = { win: win.length, today: dayKey(state.anchor) };
  const grid = $('#kpi-grid');
  grid.innerHTML = KPI_DEFS.map((d) => `
    <article class="kpi tone-${d.tone}" aria-labelledby="kpi-${d.id}-l">
      <p class="kpi-label" id="kpi-${d.id}-l">${esc(d.label)}</p>
      <p class="kpi-value" title="${esc(d.value(res.kpi))}">${esc(d.value(res.kpi))}</p>
      <p class="kpi-sub">${esc(d.sub(res.kpi, ctx))}</p>
      ${d.spark ? `<div class="kpi-spark" id="spark-${d.id}"></div>` : ''}
    </article>`).join('') + '';
  $('#kpi-scope').textContent = res.scope + (state.ops ? ' (all sources via /metrics/ops)' : ' from rows in the window');
  const sparkData = { created: res.createdDaily, delivered: res.deliveredDaily };
  KPI_DEFS.forEach((d) => {
    if (!d.spark) return;
    const el = document.getElementById('spark-' + d.id);
    const vals = sparkData[d.spark];
    Charts.sparkline(el, vals, { title: d.label, color: d.id === 'open' ? '#6d28d9' : '#b45309', width: 160, height: 34 });
  });
}

function renderTrend(win) {
  const days = dayList();
  const created = dailyCounts(win, days, (r) => r.created);
  const delivered = dailyCounts(state.rows, days, (r) => r.deliveredAt);
  const labels = days.map((d) => d.slice(5));
  Charts.lineChart('#chart-trend', {
    labels,
    series: [
      { name: 'Requests raised', values: created, color: '#6d28d9' },
      { name: 'Delivered', values: delivered, color: '#b45309' }
    ]
  }, {
    title: 'Requests raised and delivered per day',
    desc: 'Daily requests raised and delivered over the last ' + state.days + ' days, ending ' + dayKey(state.anchor) + '.',
    emptyText: 'No requests in this window yet.'
  });
}

function renderFunnel(win) {
  const items = STAGES.map((s) => ({ label: STAGE_LABEL[s], value: win.filter((r) => reached(r, s)).length }));
  Charts.funnel('#chart-funnel', { items }, {
    title: 'Request funnel by stage',
    desc: 'Requests that reached each stage in the window. Counts are cumulative.',
    emptyText: 'No requests in this window yet.'
  });
  const noMatch = win.filter((r) => r.status === 'no_match').length;
  const cancelled = win.filter((r) => r.status === 'cancelled').length;
  $('#funnel-note').textContent = `Side paths in window: ${fmtNum(noMatch)} no match, ${fmtNum(cancelled)} cancelled.`;
}

function renderStageTimes(win) {
  const durs = {};
  win.forEach((r) => {
    for (let k = 0; k < r.history.length - 1; k++) {
      const stage = r.history[k].to;
      const hours = (r.history[k + 1].at - r.history[k].at) / 36e5;
      if (hours < 0) continue;
      (durs[stage] = durs[stage] || []).push(hours);
    }
  });
  const items = STAGES.filter((s) => s !== 'closed' && durs[s] && durs[s].length)
    .map((s) => ({ label: STAGE_LABEL[s], value: Math.round(median(durs[s]) * 10) / 10 }));
  Charts.barChart('#chart-stage', { items }, {
    title: 'Median hours per stage',
    desc: 'Median hours requests spend in each stage, from their status history.',
    valueFormat: (v) => fmtNum(v, 1) + ' h',
    emptyText: 'Stage timings need status history, which this window does not have.'
  });
}

function renderHeatmap(win) {
  const days = dayList();
  const groups = new Map();
  win.forEach((r) => groups.set(r.clusterId, (groups.get(r.clusterId) || 0) + 1));
  const top = [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map((e) => e[0]);
  const values = top.map((cid) => dailyCounts(win.filter((r) => r.clusterId === cid), days, (r) => r.created));
  Charts.heatmap('#chart-heat', {
    rows: top.map(clusterName),
    cols: days.map((d) => d.slice(5)),
    values
  }, {
    title: 'Requests by cluster and day',
    desc: 'Heatmap: each row is a cluster, each column a day in the window, darker means more requests raised.',
    colLabelEvery: Math.max(1, Math.ceil(days.length / 10)),
    emptyText: 'No cluster activity in this window.'
  });
}

function renderDonut(win) {
  const counts = {};
  win.forEach((r) => { counts[r.category] = (counts[r.category] || 0) + 1; });
  const items = Object.entries(counts).sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value, color: CATEGORY_COLORS[label] }));
  Charts.donutChart('#chart-donut', { items }, {
    title: 'Part categories',
    desc: 'Share of requests by part category in the window.',
    centerValue: win.length,
    centerLabel: 'requests',
    emptyText: 'No requests in this window yet.'
  });
}

function renderUnmatched(win) {
  const counts = new Map();
  win.filter((r) => r.status === 'no_match' || (r.partId == null && !reached(r, 'matched') && r.status !== 'cancelled'))
    .forEach((r) => {
      const k = normTerm(r.part);
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    });
  const items = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([label, value]) => ({ label, value }));
  Charts.barChart('#chart-unmatched', { items }, {
    title: 'Top unmatched search terms',
    desc: 'Most frequent part descriptions factories typed that did not match a catalogue part.',
    valueFormat: (v) => fmtNum(v) + ' req',
    emptyText: 'Every request in this window matched a part.'
  });
}

function renderQuality(win) {
  const q = state.quality || {};
  const stock = state.stock;
  const localStale = stock ? stock.filter(isStale).length : null;
  const items = [
    {
      name: 'Unmatched stock', note: 'Stock rows with no catalogue match',
      count: pick(q, ['unmatched_stock', 'unmatched_stock_count'], stock ? stock.filter((s) => !s.part_id).length : null),
      base: stock ? stock.length : null
    },
    {
      name: 'Duplicates', note: 'Repeat requests with the same idempotency key, dropped',
      count: pick(q, ['duplicates', 'duplicate_count'], state.dups),
      base: state.rawCount
    },
    {
      name: 'Unit conflicts', note: 'Sheet unit disagrees with the catalogue unit',
      count: pick(q, ['unit_conflicts', 'unit_conflict_count'], stock ? stock.filter((s) => s.unit_conflict === true || (s.unit_raw && s.part_unit && s.unit_raw !== s.part_unit)).length : null),
      base: stock ? stock.length : null
    },
    {
      name: 'Stale listings', note: 'Listing past its expiry date',
      count: pick(q, ['stale_listings', 'stale_listing_count'], localStale),
      base: stock ? stock.length : null
    },
    {
      name: 'Unreadable dates', note: 'Rows skipped because the timestamp could not be read',
      count: state.dropped,
      base: state.rawCount
    }
  ];
  const list = $('#dq-list');
  list.innerHTML = items.map((it) => {
    let tone = 'na';
    let rate = null;
    if (it.count != null) {
      rate = it.base ? it.count / it.base : null;
      if (it.count === 0) tone = 'ok';
      else if (rate != null && rate <= 0.05) tone = 'warn';
      else tone = 'bad';
    }
    const countText = it.count == null ? 'n/a' : fmtNum(it.count);
    const rateText = rate == null ? '' : ' · ' + fmtNum(rate * 100, 1) + '%';
    const label = tone === 'ok' ? 'OK' : tone === 'warn' ? 'Watch' : tone === 'bad' ? 'Action' : 'No feed';
    return `<li class="dq-row">
      <div><p class="dq-name">${esc(it.name)}</p><p class="dq-note">${esc(it.note)}</p></div>
      <div class="dq-right"><span class="pill tone-${tone}">${label}</span><span class="dq-count">${esc(countText)}${esc(rateText)}</span></div>
    </li>`;
  }).join('');
  $('#dq-source').textContent = state.quality
    ? 'Counts from /metrics/quality.'
    : 'Counts computed locally from the snapshot' + (stock ? ' and stock.json.' : '. Stock-based checks show n/a until data/stock.json is present.');
}

/* ---------- table ---------- */

const COLUMNS = [
  { key: 'id', label: 'Request' },
  { key: 'factory', label: 'Factory' },
  { key: 'cluster', label: 'Cluster' },
  { key: 'part', label: 'Part requested' },
  { key: 'category', label: 'Category' },
  { key: 'urgency', label: 'Urgency' },
  { key: 'status', label: 'Status' },
  { key: 'created', label: 'Created (UTC)' },
  { key: 'hours', label: 'Hours to deliver' }
];

function sortValue(r, key) {
  switch (key) {
    case 'id': return r.id;
    case 'factory': return factoryName(r.factoryId);
    case 'cluster': return clusterName(r.clusterId);
    case 'part': return r.part;
    case 'category': return r.category;
    case 'urgency': return r.urgency;
    case 'status': return r.status;
    case 'created': return r.created;
    case 'hours': return r.deliveredAt != null ? (r.deliveredAt - r.created) / 36e5 : -1;
    default: return '';
  }
}

function tableRows(win) {
  const q = state.q.trim().toLowerCase();
  let rows = win.filter((r) => state.status === 'all' || r.status === state.status);
  if (q) {
    rows = rows.filter((r) => [r.id, factoryName(r.factoryId), clusterName(r.clusterId), r.part, r.category, r.status]
      .some((v) => String(v).toLowerCase().includes(q)));
  }
  const { key, dir } = state.sort;
  rows = [...rows].sort((a, b) => {
    const x = sortValue(a, key), y = sortValue(b, key);
    if (x < y) return -1 * dir;
    if (x > y) return 1 * dir;
    return 0;
  });
  return rows;
}

function fmtDate(ms) {
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

function renderTable(win) {
  const head = $('#req-thead');
  head.innerHTML = '<tr>' + COLUMNS.map((c) => {
    const active = state.sort.key === c.key;
    const aria = active ? (state.sort.dir > 0 ? 'ascending' : 'descending') : 'none';
    return `<th scope="col" aria-sort="${aria}"><button type="button" class="th-btn" data-sort="${c.key}">${esc(c.label)}<span aria-hidden="true">${active ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</span></button></th>`;
  }).join('') + '</tr>';

  const rows = tableRows(win);
  const shown = rows.slice(0, 100);
  $('#req-tbody').innerHTML = shown.length ? shown.map((r) => {
    const hrs = r.deliveredAt != null ? fmtHours((r.deliveredAt - r.created) / 36e5) : '–';
    return `<tr>
      <td>${esc(r.id)}</td>
      <td>${esc(factoryName(r.factoryId))}</td>
      <td>${esc(clusterName(r.clusterId))}</td>
      <td>${esc(r.part)}</td>
      <td>${esc(r.category)}</td>
      <td><span class="pill tone-${r.urgency === 'line_down' ? 'bad' : r.urgency === 'critical' ? 'warn' : 'muted'}">${esc(r.urgency)}</span></td>
      <td>${esc(r.status)}</td>
      <td class="num">${esc(fmtDate(r.created))}</td>
      <td class="num">${esc(hrs)}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="9" class="empty-cell">No requests match these filters.</td></tr>';

  $('#table-count').textContent = `Showing ${fmtNum(shown.length)} of ${fmtNum(rows.length)} matching requests (CSV exports all ${fmtNum(rows.length)}).`;
}

function csvCell(v) {
  let s = v == null ? '' : String(v);
  // Guard against spreadsheet formula injection.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportCsv() {
  const rows = tableRows(windowRows());
  const header = ['request_id', 'factory', 'cluster', 'part_requested', 'category', 'urgency', 'status', 'created_utc', 'hours_to_deliver'];
  const lines = [header.join(',')];
  rows.forEach((r) => {
    const hrs = r.deliveredAt != null ? Math.round((r.deliveredAt - r.created) / 36e5 * 10) / 10 : '';
    lines.push([r.id, factoryName(r.factoryId), clusterName(r.clusterId), r.part, r.category, r.urgency, r.status,
      new Date(r.created).toISOString(), hrs].map(csvCell).join(','));
  });
  const blob = new Blob(['\ufeff' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sparesetu-requests-${state.days}d-${dayKey(state.anchor)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#table-count').textContent = `Exported ${fmtNum(rows.length)} rows to CSV.`;
}

function renderStatusOptions() {
  const sel = $('#f-status');
  const current = sel.value || 'all';
  const statuses = [...new Set(state.rows.map((r) => r.status))].sort();
  sel.innerHTML = '<option value="all">All statuses</option>' + statuses.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  sel.value = statuses.includes(current) || current === 'all' ? current : 'all';
  state.status = sel.value;
}

/* ---------- orchestration ---------- */

function renderAll() {
  const win = windowRows();
  renderStatusOptions();
  renderMeta();
  renderKpis(computeKpis(win, dayList()), win);
  renderTrend(win);
  renderFunnel(win);
  renderStageTimes(win);
  renderHeatmap(win);
  renderDonut(win);
  renderUnmatched(win);
  renderQuality(win);
  renderTable(win);
}

function rerenderTable() {
  renderTable(windowRows());
}

function bindControls() {
  scope.querySelectorAll('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const days = Number(btn.getAttribute('data-range'));
      if (days === state.days) return;
      state.days = days;
      scope.querySelectorAll('[data-range]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      refresh();
    });
  });
  $('#refresh-btn').addEventListener('click', refresh);
  $('#csv-btn').addEventListener('click', exportCsv);
  let t = null;
  $('#f-search').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.q = e.target.value; rerenderTable(); }, 150);
  });
  $('#f-status').addEventListener('change', (e) => { state.status = e.target.value; rerenderTable(); });
  $('#req-thead').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sort]');
    if (!btn) return;
    const key = btn.getAttribute('data-sort');
    state.sort = state.sort.key === key ? { key, dir: -state.sort.dir } : { key, dir: key === 'created' || key === 'hours' ? -1 : 1 };
    rerenderTable();
  });
  scope.querySelectorAll('[data-range]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-range')) === state.days));
  });
}

// Mounts the ops console into `root` (the #ops-root element, or document on ops.html). The router calls
// mountOps(root) after injecting views/ops.html. Returns a teardown that stops the polling timer.
export function mountOps(root = document) {
  if (state.timer) clearInterval(state.timer);
  scope = root || document;
  Charts = window.SpareSetuCharts;
  if (!Charts) throw new Error('charts.js must be loaded before ops.js');
  bindControls();
  loadAux().then(refresh).catch((err) => console.error('SpareSetu ops failed to load:', err));
  state.timer = setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  return () => {
    clearInterval(state.timer);
    state.timer = null;
  };
}

// Standalone page (ops.html): mount on load. The router imports this module before the view exists.
if (document.getElementById('ops-root')) {
  mountOps(document);
}
