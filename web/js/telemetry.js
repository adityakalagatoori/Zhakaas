/*! SpareSetu: Pre-Breakdown Alert panel (feature: telemetry).
 *
 * export function mountTelemetry(root, opts) -> { refresh(), destroy() }
 *   root  element or CSS selector. Its contents are replaced by the panel.
 *   opts  { apiBase: '' , factoryId: 'F-001', pollMs: 5000, actor: '' }
 *
 * Reads  GET  /api/v1/features/telemetry/alerts/{factory_id}
 *        GET  /api/v1/features/telemetry/drafts/{factory_id}
 * Writes POST /api/v1/features/telemetry/drafts/{draft_id}/confirm  (human only)
 *
 * Nothing here orders anything. A draft stays 'draft' until a named person confirms it.
 * Sparklines are hand-written SVG with no dependencies.
 */

const NS = 'http://www.w3.org/2000/svg';
const PATH = '/api/v1/features/telemetry';
const CHANNEL_LABEL = {
  vibration_rms: 'Vibration RMS (g)',
  temperature_c: 'Temperature (\u00B0C)',
  current_a: 'Current (A)',
};
const LEVEL_LABEL = { normal: 'Normal', watch: 'Watch', warning: 'Warning' };

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const child of children || []) {
    if (child == null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svgEl(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
  return node;
}

/**
 * Draw a sparkline into a new <svg>. values: number[]; band: {centre, halfWidth} optional.
 * Returns an SVG element with a <title> and <desc> for screen readers.
 */
export function sparkline(values, opts = {}) {
  const w = opts.width || 240;
  const h = opts.height || 56;
  const pad = 4;
  const label = opts.label || 'Trend';
  const svg = svgEl('svg', {
    viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, role: 'img',
    class: 'tlm-spark', preserveAspectRatio: 'none',
  });
  svg.append(svgEl('title', {}));
  svg.firstChild.textContent = label;
  const desc = svgEl('desc', {});
  desc.textContent = values.length ? `${values.length} readings, last ${values[values.length - 1]}` : 'No readings yet';
  svg.append(desc);

  if (!values || values.length < 2) {
    svg.append(svgEl('line', { x1: pad, y1: h / 2, x2: w - pad, y2: h / 2, class: 'tlm-spark-empty' }));
    return svg;
  }

  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (opts.band) {
    lo = Math.min(lo, opts.band.centre - opts.band.halfWidth);
    hi = Math.max(hi, opts.band.centre + opts.band.halfWidth);
  }
  const span = hi - lo || 1;
  const x = (i) => pad + (i * (w - 2 * pad)) / (values.length - 1);
  const y = (v) => h - pad - ((v - lo) * (h - 2 * pad)) / span;

  if (opts.band) {
    const top = y(opts.band.centre + opts.band.halfWidth);
    const bottom = y(opts.band.centre - opts.band.halfWidth);
    svg.append(svgEl('rect', {
      x: pad, y: top, width: w - 2 * pad, height: Math.max(bottom - top, 0), class: 'tlm-spark-band',
    }));
  }

  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  svg.append(svgEl('path', { d, class: 'tlm-spark-line', fill: 'none' }));
  const last = values[values.length - 1];
  svg.append(svgEl('circle', { cx: x(values.length - 1), cy: y(last), r: 2.5, class: 'tlm-spark-dot' }));
  return svg;
}

function fmtTime(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function machineCard(m) {
  const level = m.level || 'normal';
  const ch = m.channel || 'vibration_rms';
  const series = (m.series && m.series[ch]) || [];
  const base = m.baseline && m.baseline[ch];
  const band = base ? { centre: base.reference_mean, halfWidth: 4 * base.reference_sd } : null;
  const z = m.z_by_channel ? m.z_by_channel[ch] : null;

  const head = el('header', { class: 'tlm-card-head' }, [
    el('h3', { class: 'tlm-machine', text: m.machine_id }),
    el('span', { class: `tlm-pill tlm-pill--${level}`, text: LEVEL_LABEL[level] || level }),
  ]);
  const meta = el('dl', { class: 'tlm-meta' }, [
    el('dt', { text: 'Watching' }), el('dd', { text: CHANNEL_LABEL[ch] || ch }),
    el('dt', { text: 'Consecutive anomalies' }), el('dd', { text: String(m.consecutive_anomalies || 0) }),
    el('dt', { text: 'Score (z)' }), el('dd', { text: z == null ? '\u2014' : Number(z).toFixed(2) }),
    el('dt', { text: 'Since' }), el('dd', { text: fmtTime(m.since) }),
  ]);
  const spark = el('div', { class: 'tlm-spark-wrap' }, [
    sparkline(series, { label: `${m.machine_id} ${CHANNEL_LABEL[ch] || ch}`, band }),
  ]);
  const draft = m.draft_request_id
    ? el('p', { class: 'tlm-draft-note' }, [
      'Draft request ', el('code', { text: m.draft_request_id }),
      ' (planned, not confirmed)',
    ])
    : null;

  return el('article', { class: `tlm-card tlm-card--${level}`, 'data-machine': m.machine_id },
    [head, spark, meta, draft]);
}

function draftRow(d, actorInput, onConfirm) {
  const confirmBtn = el('button', {
    type: 'button', class: 'tlm-btn', 'data-draft': d.id, disabled: d.status !== 'draft',
  }, ['Confirm draft']);
  confirmBtn.addEventListener('click', () => onConfirm(d.id));
  return el('li', { class: 'tlm-draft' }, [
    el('code', { text: d.id }),
    ` ${d.machine_id} \u00B7 ${d.part_query} \u00B7 urgency ${d.urgency} \u00B7 `,
    el('span', { class: 'tlm-status', text: d.status }),
    ' ',
    d.status === 'draft' ? confirmBtn : el('span', { class: 'tlm-muted', text: `confirmed by ${d.confirmed_by || '\u2014'}` }),
  ]);
}

export function mountTelemetry(root, opts = {}) {
  const host = typeof root === 'string' ? document.querySelector(root) : root;
  if (!host) throw new Error('mountTelemetry: root not found');
  const apiBase = (opts.apiBase || '').replace(/\/$/, '');
  const pollMs = opts.pollMs || 5000;
  let factoryId = opts.factoryId || 'F-001';
  let timer = null;
  let destroyed = false;
  let inflight = null;

  const factoryInput = el('input', {
    type: 'text', class: 'tlm-input', value: factoryId, maxlength: '40',
    'aria-label': 'Factory id', pattern: '[A-Za-z0-9][A-Za-z0-9_-]{0,39}',
  });
  const actorInput = el('input', {
    type: 'text', class: 'tlm-input', placeholder: 'Your name (to confirm)', maxlength: '80',
    'aria-label': 'Name of the person confirming a draft', value: opts.actor || '',
  });
  const refreshBtn = el('button', { type: 'button', class: 'tlm-btn tlm-btn--ghost' }, ['Refresh']);
  const status = el('p', { class: 'tlm-status-line', role: 'status', 'aria-live': 'polite' });
  const grid = el('div', { class: 'tlm-grid' });
  const draftList = el('ul', { class: 'tlm-drafts' });
  const draftsHead = el('h3', { class: 'tlm-sub', text: 'Draft spare-part requests' });

  host.replaceChildren(el('section', { class: 'tlm' }, [
    el('header', { class: 'tlm-head' }, [
      el('div', {}, [
        el('h2', { class: 'tlm-title', text: 'Pre-Breakdown Alert' }),
        el('p', { class: 'tlm-lede', text: 'Machines drifting from their own baseline. Drafts wait for a person to confirm.' }),
      ]),
      el('div', { class: 'tlm-controls' }, [factoryInput, refreshBtn]),
    ]),
    status,
    grid,
    draftsHead,
    draftList,
    el('div', { class: 'tlm-confirm' }, [actorInput]),
  ]));

  function setStatus(msg, isError) {
    status.textContent = msg;
    status.className = isError ? 'tlm-status-line tlm-status-line--error' : 'tlm-status-line';
  }

  async function getJson(path) {
    const res = await fetch(`${apiBase}${PATH}${path}`, { headers: { Accept: 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((body.error && body.error.message) || `HTTP ${res.status}`);
    return body;
  }

  async function refresh() {
    if (destroyed) return;
    if (inflight) return inflight;
    const id = factoryInput.value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(id)) {
      setStatus('Factory id must be letters, digits, "-" or "_".', true);
      return;
    }
    factoryId = id;
    inflight = (async () => {
      try {
        const [alerts, drafts] = await Promise.all([
          getJson(`/alerts/${encodeURIComponent(factoryId)}`),
          getJson(`/drafts/${encodeURIComponent(factoryId)}`),
        ]);
        render(alerts, drafts);
        setStatus(`Updated ${new Date().toLocaleTimeString()} \u00B7 ${alerts.items.length} warning(s)`);
      } catch (err) {
        grid.replaceChildren(el('p', { class: 'tlm-empty', text: 'Telemetry is unavailable right now.' }));
        setStatus(`Could not load alerts: ${err.message}`, true);
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  function render(alerts, drafts) {
    const machines = (alerts.machines || []).slice().sort((a, b) => {
      const rank = { warning: 0, watch: 1, normal: 2 };
      return (rank[a.level] ?? 3) - (rank[b.level] ?? 3) || a.machine_id.localeCompare(b.machine_id);
    });
    if (!machines.length) {
      grid.replaceChildren(el('p', { class: 'tlm-empty', text: 'No readings for this factory yet.' }));
    } else {
      grid.replaceChildren(...machines.map(machineCard));
    }
    const items = drafts.items || [];
    draftList.replaceChildren(...(items.length
      ? items.map((d) => draftRow(d, actorInput, confirm))
      : [el('li', { class: 'tlm-muted', text: 'No drafts. Nothing needs confirming.' })]));
  }

  async function confirm(draftId) {
    const actor = actorInput.value.trim();
    if (!actor) {
      setStatus('Enter your name before confirming a draft.', true);
      actorInput.focus();
      return;
    }
    try {
      const res = await fetch(`${apiBase}${PATH}/drafts/${encodeURIComponent(draftId)}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ actor }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((body.error && body.error.message) || `HTTP ${res.status}`);
      setStatus(`${draftId} confirmed by ${actor}`);
      await refresh();
    } catch (err) {
      setStatus(`Could not confirm ${draftId}: ${err.message}`, true);
    }
  }

  refreshBtn.addEventListener('click', () => refresh());
  factoryInput.addEventListener('change', () => refresh());

  refresh();
  if (pollMs > 0) timer = setInterval(refresh, pollMs);

  return {
    refresh,
    destroy() {
      destroyed = true;
      if (timer) clearInterval(timer);
      host.replaceChildren();
    },
  };
}

export default mountTelemetry;
