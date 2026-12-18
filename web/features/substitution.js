/*
 * Substitution Advisor widget. Exports mountSubstitution(root).
 *
 *   mountSubstitution(root) renders the panel into `root` and returns { destroy() }.
 *   Optional root.dataset.partId auto-runs a lookup; root.dataset.clusterId scopes it.
 *
 * Calls GET /api/v1/features/substitution/{part_id}?cluster_id=... (API base from
 * window.SPARESETU_API_BASE, default /api/v1). Risk labels: safe, check with engineer,
 * do not substitute. All server text is inserted with textContent, never innerHTML.
 */

const API_BASE = (
  (typeof window !== 'undefined' && window.SPARESETU_API_BASE) || '/api/v1'
).replace(/\/+$/, '');
const TIMEOUT_MS = 6000;

const RISK = {
  safe: { cls: 'ss-risk--safe', label: 'Safe to substitute', icon: '✓' },
  check_with_engineer: { cls: 'ss-risk--check', label: 'Check with engineer', icon: '!' },
  do_not_substitute: { cls: 'ss-risk--block', label: 'Do not substitute', icon: '✕' },
};

const CLUSTERS = [
  { id: '', label: 'All clusters' },
  { id: 'C-001', label: 'MIDC Chakan, Pune' },
  { id: 'C-002', label: 'MIDC Bhosari, Pune' },
  { id: 'C-003', label: 'MIHAN, Nagpur' },
];

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function fetchAdvice(partId, clusterId, signal) {
  const qs = clusterId ? `?cluster_id=${encodeURIComponent(clusterId)}` : '';
  const res = await fetch(`${API_BASE}/features/substitution/${encodeURIComponent(partId)}${qs}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  let body = null;
  try {
    body = await res.json();
  } catch (_) {
    body = null;
  }
  if (!res.ok) {
    const detail = body && typeof body.detail === 'string' ? body.detail : `Request failed (${res.status})`;
    const err = new Error(detail);
    err.status = res.status;
    throw err;
  }
  return body;
}

function fmtQty(n) {
  return Number(n || 0).toLocaleString('en-IN');
}

function specLine(spec) {
  const entries = Object.entries(spec || {});
  if (!entries.length) return 'No specification recorded';
  return entries.map(([k, v]) => `${k.replace(/_mm$/, ' mm').replace(/_v$/, ' V')}: ${v}`).join(' · ');
}

function renderRequested(part, scope, body) {
  const stockLine = body.exact_in_stock
    ? `In stock: ${fmtQty(body.exact_stock.total_qty)} units across ${body.exact_stock.suppliers} supplier(s). No substitute needed.`
    : 'Not in stock in this scope. Compatible alternates are listed below.';
  return el('section', { class: 'ss-requested' }, [
    el('div', { class: 'ss-eyebrow', text: 'Requested part' }),
    el('h3', { class: 'ss-title', text: part.canonical_name || part.part_id }),
    el('p', { class: 'ss-meta', text: `${part.part_number || '-'} · ${part.category || 'other'} · ${specLine(part.spec)}` }),
    el('div', {
      class: `ss-status ${body.exact_in_stock ? 'ss-status--ok' : 'ss-status--need'}`,
      text: stockLine,
    }),
    el('p', { class: 'ss-scope', text: scope.cluster_id ? `Scope: cluster ${scope.cluster_id}` : 'Scope: all clusters' }),
  ]);
}

function renderSummary(summary) {
  const chip = (key, label) =>
    el('div', { class: `ss-chip ${RISK[key].cls}` }, [
      el('span', { class: 'ss-chip-count', text: String(summary[key] || 0) }),
      el('span', { class: 'ss-chip-label', text: label }),
    ]);
  return el('div', { class: 'ss-summary' }, [
    chip('safe', 'safe'),
    chip('check_with_engineer', 'check with engineer'),
    chip('do_not_substitute', 'do not substitute'),
  ]);
}

function renderSubstitute(sub, rank) {
  const risk = RISK[sub.risk] || RISK.do_not_substitute;
  const pct = Math.round((sub.score || 0) * 100);
  const list = (items, cls) =>
    items && items.length
      ? el('ul', { class: `ss-reasons ${cls}` }, items.map((t) => el('li', { text: t })))
      : null;
  return el('article', { class: `ss-card ${risk.cls}`, 'data-part-id': sub.part_id }, [
    el('header', { class: 'ss-card-head' }, [
      el('span', { class: 'ss-rank', text: `#${rank}` }),
      el('div', { class: 'ss-card-id' }, [
        el('h4', { class: 'ss-card-name', text: sub.canonical_name || sub.part_id }),
        el('p', { class: 'ss-card-pn', text: `${sub.part_number || '-'} · ${sub.part_id}` }),
      ]),
      el('span', { class: `ss-badge ${risk.cls}` }, [
        el('span', { class: 'ss-badge-icon', 'aria-hidden': 'true', text: risk.icon }),
        el('span', { text: risk.label }),
      ]),
    ]),
    el('div', { class: 'ss-score', role: 'img', 'aria-label': `Compatibility score ${pct} percent` }, [
      el('div', { class: 'ss-score-bar', style: `width:${pct}%` }),
      el('span', { class: 'ss-score-text', text: `${pct}% compatible on critical fields` }),
    ]),
    list(sub.reasons, 'ss-reasons--ok'),
    list(sub.checks, 'ss-reasons--check'),
    list(sub.blockers, 'ss-reasons--block'),
    el('footer', { class: 'ss-card-foot', text: `${fmtQty(sub.stock.total_qty)} in stock · ${sub.stock.suppliers} supplier(s) · best: ${sub.stock.best_supplier.supplier_name || sub.stock.best_supplier.supplier_id} (${fmtQty(sub.stock.best_supplier.qty)})` }),
  ]);
}

function renderResults(body) {
  const frag = document.createDocumentFragment();
  frag.append(renderRequested(body.requested, body.scope, body));
  if (!body.needs_substitute) return frag;

  frag.append(renderSummary(body.summary));
  if (!body.substitutes.length) {
    frag.append(el('div', {
      class: 'ss-empty',
      text: 'No compatible alternates are in stock in this scope. Try all clusters, or raise a request for an engineer review.',
    }));
    return frag;
  }
  const grid = el('div', { class: 'ss-grid' });
  body.substitutes.forEach((sub, i) => grid.append(renderSubstitute(sub, i + 1)));
  frag.append(grid);
  return frag;
}

export function mountSubstitution(root) {
  if (!root) throw new Error('mountSubstitution: root element is required');
  root.classList.add('ss-root');

  const input = el('input', {
    class: 'ss-input',
    type: 'search',
    name: 'part_id',
    placeholder: 'Part id, e.g. P-001',
    'aria-label': 'Part id',
    maxlength: '40',
    autocomplete: 'off',
    value: root.dataset.partId || '',
  });
  const select = el('select', { class: 'ss-select', 'aria-label': 'Cluster scope' },
    CLUSTERS.map((c) => el('option', { value: c.id, text: c.label })));
  select.value = root.dataset.clusterId || '';
  const button = el('button', { class: 'ss-btn', type: 'submit', text: 'Find alternates' });
  const form = el('form', { class: 'ss-form', role: 'search' }, [input, select, button]);
  const output = el('div', { class: 'ss-output', 'aria-live': 'polite' });
  root.replaceChildren(
    el('div', { class: 'ss-head' }, [
      el('h2', { class: 'ss-heading', text: 'Substitution Advisor' }),
      el('p', { class: 'ss-sub', text: 'When the exact part is not in stock nearby, see which alternates match on bore, OD, width, length, section, voltage and thread.' }),
    ]),
    form,
    output,
  );

  let controller = null;

  async function run(partId, clusterId) {
    const id = (partId || '').trim();
    if (!id) {
      output.replaceChildren(el('div', { class: 'ss-empty', text: 'Enter a part id to look up alternates.' }));
      return;
    }
    if (controller) controller.abort();
    controller = new AbortController();
    const timer = setTimeout(() => controller && controller.abort(), TIMEOUT_MS);
    button.disabled = true;
    output.replaceChildren(el('div', { class: 'ss-loading', text: 'Checking stock and specifications…' }));
    try {
      const body = await fetchAdvice(id, clusterId, controller.signal);
      output.replaceChildren(renderResults(body));
    } catch (err) {
      if (err.name === 'AbortError') {
        output.replaceChildren(el('div', { class: 'ss-error', text: 'The lookup timed out. Please try again.' }));
      } else {
        const msg = err.status === 404 ? `No part found with id "${id}".` : err.status === 400 ? 'That part id is not valid.' : err.message;
        output.replaceChildren(el('div', { class: 'ss-error', text: msg }));
      }
    } finally {
      clearTimeout(timer);
      button.disabled = false;
    }
  }

  const onSubmit = (ev) => {
    ev.preventDefault();
    run(input.value, select.value);
  };
  form.addEventListener('submit', onSubmit);

  if (root.dataset.partId) run(root.dataset.partId, select.value);

  return {
    destroy() {
      if (controller) controller.abort();
      form.removeEventListener('submit', onSubmit);
      root.replaceChildren();
      root.classList.remove('ss-root');
    },
  };
}

export default mountSubstitution;
