/* SpareSetu Demand Forecast and Reorder Advisor (feature module).
 * Vanilla ES module, no CDN. Exports mountForecast(root, options).
 *
 * Data: GET /api/v1/features/forecast/{factory_id}?service_level=&lead_time_days=&on_hand=
 * options.data may pass a pre-computed response (used when the API is down).
 * options.factoryId sets the initial factory, options.baseUrl overrides the API base.
 * Chart: hand-written SVG line chart of the 30-day forecast with safety-stock band and reorder line.
 */

const API_BASE = '/api/v1/features/forecast';
const SERVICE_LEVELS = [90, 95, 99];
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (typeof v === 'function') node.addEventListener(k.replace(/^on/, ''), v);
    else if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function fmt(n, digits = 0) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '–';
  return n.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** Renders the forecast line chart into a new <svg>. Returns the element. */
export function renderForecastChart(part, { width = 640, height = 260 } = {}) {
  const pad = { top: 16, right: 16, bottom: 28, left: 48 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const days = part.forecast_daily || [];
  const n = days.length;

  const root = svg('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': `30-day demand forecast for ${part.part_name}`,
    class: 'fc-chart',
    preserveAspectRatio: 'xMidYMid meet',
  });
  if (n === 0) return root;

  // band: per-day safety margin, z * daily stdev (not the lead-time safety stock)
  const band = part.band || 0;
  const cumulative = days.map((_, i) => days.slice(0, i + 1).reduce((a, b) => a + b, 0));
  const peakDaily = Math.max(...days, 0);
  const yMax = Math.max(peakDaily + band, 1);
  const x = (i) => pad.left + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const y = (v) => pad.top + h - (Math.min(v, yMax) / yMax) * h;

  // Grid and y-axis labels
  for (let g = 0; g <= 4; g++) {
    const v = (yMax * g) / 4;
    root.append(svg('line', { x1: pad.left, x2: pad.left + w, y1: y(v), y2: y(v), class: 'fc-grid' }));
    const label = svg('text', { x: pad.left - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'fc-axis' });
    label.textContent = fmt(v, v < 10 ? 1 : 0);
    root.append(label);
  }

  // Safety-stock band around the daily forecast
  const upper = days.map((v, i) => `${x(i)},${y(v + band)}`);
  const lower = days.map((v, i) => `${x(i)},${y(Math.max(0, v - band))}`).reverse();
  root.append(svg('polygon', { points: [...upper, ...lower].join(' '), class: 'fc-band' }));

  // Forecast line and points
  const points = days.map((v, i) => `${x(i)},${y(v)}`).join(' ');
  root.append(svg('polyline', { points, class: 'fc-line', fill: 'none' }));
  days.forEach((v, i) => {
    const c = svg('circle', { cx: x(i), cy: y(v), r: 2.5, class: 'fc-dot' });
    const t = svg('title');
    t.textContent = `Day ${i + 1}: ${fmt(v, 2)} units (cumulative ${fmt(cumulative[i], 1)})`;
    c.append(t);
    root.append(c);
  });

  // X-axis labels: first, middle, last
  for (const i of [0, Math.floor((n - 1) / 2), n - 1]) {
    const label = svg('text', { x: x(i), y: height - 8, 'text-anchor': 'middle', class: 'fc-axis' });
    label.textContent = `D+${i + 1}`;
    root.append(label);
  }
  return root;
}

function kpi(label, value, tone = '') {
  return el('div', { class: `fc-kpi ${tone}`.trim() }, [
    el('span', { class: 'fc-kpi-label', text: label }),
    el('strong', { class: 'fc-kpi-value', text: value }),
  ]);
}

function renderSummary(data) {
  const s = data.summary || {};
  return el('div', { class: 'fc-kpis' }, [
    kpi('Parts forecast', fmt(s.parts_forecast)),
    kpi('Units next 30 days', fmt(s.forecast_30d_units)),
    kpi('Units to hold', fmt(s.units_to_hold), s.units_to_hold ? 'fc-kpi-warn' : ''),
    kpi('Parts at risk', fmt(s.parts_at_risk), s.parts_at_risk ? 'fc-kpi-danger' : ''),
    kpi('Unmatched requests', fmt(s.unmatched_requests)),
  ]);
}

function renderPartList(data, selectedId, onSelect) {
  const list = el('ul', { class: 'fc-parts', role: 'listbox', 'aria-label': 'Parts' });
  for (const p of data.parts) {
    const active = p.part_id === selectedId;
    const item = el('li', {
      class: `fc-part${active ? ' is-active' : ''}`,
      role: 'option',
      tabindex: '0',
      'aria-selected': active ? 'true' : 'false',
      'data-part': p.part_id,
    }, [
      el('span', { class: 'fc-part-name', text: p.part_name }),
      el('span', { class: 'fc-part-meta', text: `${fmt(p.forecast_30d, 1)} ${p.unit} / 30d` }),
      p.recommendation.hold_units > 0
        ? el('span', { class: 'fc-tag', text: `hold ${p.recommendation.hold_units}` })
        : el('span', { class: 'fc-tag fc-tag-ok', text: 'covered' }),
    ]);
    const pick = () => onSelect(p.part_id);
    item.addEventListener('click', pick);
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    });
    list.append(item);
  }
  return list;
}

function renderDetail(part, data) {
  const rec = part.recommendation;
  return el('section', { class: 'fc-detail', 'aria-label': 'Selected part' }, [
    el('h3', { text: part.part_name }),
    el('p', { class: 'fc-advice', text: rec.text }),
    el('dl', { class: 'fc-dl' }, [
      el('dt', { text: 'Supplier' }), el('dd', { text: rec.supplier_id || 'not assigned yet' }),
      el('dt', { text: 'Hold before' }), el('dd', { text: rec.before_date || 'no hold needed' }),
      el('dt', { text: 'Safety stock' }), el('dd', { text: `${fmt(part.safety_stock, 1)} ${part.unit}` }),
      el('dt', { text: 'Reorder point' }), el('dd', { text: `${fmt(part.reorder_point, 1)} ${part.unit}` }),
      el('dt', { text: 'Daily mean / stdev' }),
      el('dd', { text: `${fmt(part.daily_mean, 2)} / ${fmt(part.daily_stdev, 2)}` }),
      el('dt', { text: 'Service level' }),
      el('dd', { text: `${data.service_level}% (z = ${fmt(data.z_score, 4)})` }),
    ]),
    renderForecastChart({ ...part, band: data.z_score * part.daily_stdev }),
  ]);
}

function renderControls(state, onChange) {
  const sl = el('select', { id: 'fc-service', 'aria-label': 'Service level' },
    SERVICE_LEVELS.map((v) => el('option', {
      value: String(v), text: `${v}% service`, selected: v === state.serviceLevel ? 'selected' : null,
    })));
  const lt = el('input', {
    id: 'fc-lead', type: 'number', min: '1', max: '90', value: String(state.leadTime),
    'aria-label': 'Lead time in days',
  });
  const oh = el('input', {
    id: 'fc-onhand', type: 'number', min: '0', value: String(state.onHand),
    'aria-label': 'Units on hand per part',
  });
  const apply = el('button', { type: 'button', class: 'btn fc-apply', text: 'Recalculate' });
  const submit = () => onChange({
    serviceLevel: Number(sl.value),
    leadTime: Number(lt.value),
    onHand: Number(oh.value),
  });
  apply.addEventListener('click', submit);
  return el('form', { class: 'fc-controls', onsubmit: (e) => { e.preventDefault(); submit(); } }, [
    el('label', { for: 'fc-service' }, ['Service level ', sl]),
    el('label', { for: 'fc-lead' }, ['Lead time (days) ', lt]),
    el('label', { for: 'fc-onhand' }, ['On hand ', oh]),
    apply,
  ]);
}

async function fetchForecast(factoryId, state, { baseUrl, fetchImpl }) {
  const qs = new URLSearchParams({
    service_level: String(state.serviceLevel),
    lead_time_days: String(state.leadTime),
    on_hand: String(state.onHand),
  });
  const url = `${baseUrl}/${encodeURIComponent(factoryId)}?${qs}`;
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (body && body.error && body.error.message) || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return body;
}

/**
 * Mounts the advisor into `root`. Returns { update(data), destroy() }.
 * options: { factoryId, data, baseUrl, fetchImpl }
 */
export function mountForecast(root, options = {}) {
  if (!root) throw new Error('mountForecast: root element is required');
  const baseUrl = options.baseUrl || API_BASE;
  const fetchImpl = options.fetchImpl || ((...a) => fetch(...a));
  const state = { factoryId: options.factoryId || '', serviceLevel: 95, leadTime: 7, onHand: 0, selected: null };
  let data = null;
  let destroyed = false;

  root.classList.add('fc-root');
  const controlsHost = el('div', { class: 'fc-controls-host' });
  const factoryInput = el('input', {
    id: 'fc-factory', type: 'text', value: state.factoryId, placeholder: 'Factory id, e.g. F-001',
    'aria-label': 'Factory id', maxlength: '128',
  });
  const status = el('p', { class: 'fc-status', role: 'status', 'aria-live': 'polite' });
  const body = el('div', { class: 'fc-body' });
  root.replaceChildren(
    el('header', { class: 'fc-head' }, [
      el('h2', { text: 'Demand forecast and reorder advisor' }),
      el('p', { class: 'fc-sub', text: 'Holt linear forecast of the next 30 days from factory request history.' }),
    ]),
    el('form', {
      class: 'fc-factory-form',
      onsubmit: (e) => { e.preventDefault(); state.factoryId = factoryInput.value.trim(); load(); },
    }, [factoryInput, el('button', { type: 'submit', class: 'btn', text: 'Forecast' })]),
    controlsHost,
    status,
    body,
  );

  function render() {
    body.replaceChildren();
    if (!data) return;
    controlsHost.replaceChildren(renderControls(state, (next) => {
      Object.assign(state, next);
      load();
    }));
    body.append(renderSummary(data));
    if (!data.parts || data.parts.length === 0) {
      body.append(el('p', { class: 'fc-empty', text: 'No request history for this factory yet. Nothing to forecast.' }));
      return;
    }
    if (!data.parts.some((p) => p.part_id === state.selected)) state.selected = data.parts[0].part_id;
    const part = data.parts.find((p) => p.part_id === state.selected);
    const grid = el('div', { class: 'fc-grid-layout' }, [
      renderPartList(data, state.selected, (id) => { state.selected = id; render(); }),
      renderDetail(part, data),
    ]);
    body.append(grid);
  }

  async function load() {
    if (destroyed) return;
    if (!state.factoryId) {
      if (options.data) return applyData(options.data);
      status.textContent = 'Enter a factory id to forecast demand.';
      return;
    }
    status.textContent = 'Loading forecast...';
    status.classList.remove('is-error');
    try {
      const fresh = await fetchForecast(state.factoryId, state, { baseUrl, fetchImpl });
      applyData(fresh);
    } catch (err) {
      if (options.data && options.data.factory_id === state.factoryId) {
        applyData(options.data);
        status.textContent = 'API unreachable. Showing the last saved forecast.';
      } else {
        status.textContent = `Could not load forecast: ${err.message}`;
        status.classList.add('is-error');
        data = null;
        body.replaceChildren();
      }
    }
  }

  function applyData(next) {
    data = next;
    if (data.factory_id) state.factoryId = data.factory_id;
    factoryInput.value = state.factoryId;
    if (data.service_level) state.serviceLevel = data.service_level;
    if (data.lead_time_days) state.leadTime = data.lead_time_days;
    status.textContent = `As of ${data.as_of}. Method: ${data.method}.`;
    render();
  }

  if (options.data) applyData(options.data);
  else if (state.factoryId) load();
  else status.textContent = 'Enter a factory id to forecast demand.';

  return {
    update(next) { applyData(next); },
    destroy() { destroyed = true; root.replaceChildren(); },
  };
}

export default mountForecast;
