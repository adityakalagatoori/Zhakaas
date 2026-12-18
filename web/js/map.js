/*
 * SpareSetu cluster map and landing counter (owner: D6).
 * Vanilla ES module. No external map tiles, no CDN, no framework.
 *
 * Exports
 *   mountClusterMap(root?)   draws the SVG cluster panels into [data-cluster-grid] inside root
 *                            (defaults to #map-root). Idempotent. Call it from the router after
 *                            injecting landing markup.
 *   mountLiveCounter(scope?) fills [data-live-counter] [data-counter="..."] tiles from web/data.
 *   loadMapData()            shared, cached loader for web/data/*.json (never throws).
 *   project / haversineKm    helpers, exported for tests.
 *
 * Auto-start: when this module loads and #map-root or [data-live-counter] exist, they mount.
 */

const DATA_DIR = 'data/';
const ACTIVE = new Set(['open', 'matched', 'held', 'accepted', 'dispatched']);
const DONE = new Set(['delivered', 'closed']);
const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_W = 480;
const VIEW_H = 340;
const PAD = 52;
const KM_PER_DEG = 111;
const KIND_LABEL = { factory: 'Factory stock', dealer: 'Dealer', repair_shop: 'Repair shop' };

const mounted = new WeakMap();
let dataPromise = null;

/* ---------- geometry ---------- */

/** Haversine great-circle distance in kilometres. */
export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Simple equirectangular projection around a reference point.
 * x is east-west scaled by cos(lat0); y is north-south. Units are degrees of arc.
 */
export function project(lat, lng, lat0, lng0) {
  const k = Math.cos((lat0 * Math.PI) / 180);
  return { x: (lng - lng0) * k, y: lat - lat0 };
}

/** Fits planar points into the view with uniform scale (aspect preserved). */
function fitView(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 0.03);
  const spanY = Math.max(maxY - minY, 0.03);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const scale = Math.min((VIEW_W - 2 * PAD) / spanX, (VIEW_H - 2 * PAD) / spanY);
  return {
    scale,
    toSvg: (p) => ({
      x: VIEW_W / 2 + (p.x - cx) * scale,
      y: VIEW_H / 2 - (p.y - cy) * scale,
    }),
  };
}

/* ---------- data ---------- */

async function fetchJson(name) {
  try {
    const res = await fetch(DATA_DIR + name, { cache: 'no-cache' });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    return null; // API down, file missing, or file:// access: caller shows a fallback
  }
}

function asList(payload, key) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload[key])) return payload[key];
  if (payload && Array.isArray(payload.items)) return payload.items;
  return null;
}

function validCoord(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

function toPoint(raw, kind) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? '').trim();
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!id || !validCoord(lat, lng)) return null; // skip malformed rows instead of plotting junk
  // `kind` is the map role ('factory' | 'supplier'); the contract's supplier kind is kept as supplier_kind.
  return {
    ...raw,
    id,
    kind,
    supplier_kind: String(raw.kind ?? ''),
    lat,
    lng,
    name: String(raw.name ?? id),
  };
}

function average(values) {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function deriveClusters(points) {
  const groups = new Map();
  for (const p of points) {
    const id = String(p.cluster_id ?? '');
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(p);
  }
  return [...groups].map(([id, pts]) => ({
    id,
    name: `Cluster ${id}`,
    city: '',
    lat: average(pts.map((p) => p.lat)),
    lng: average(pts.map((p) => p.lng)),
  }));
}

/**
 * Loads clusters, factories, suppliers and requests from web/data. Never throws.
 * `loaded` is false when the core files (factories or suppliers) are missing.
 */
export function loadMapData() {
  if (!dataPromise) {
    dataPromise = (async () => {
      const [clustersRaw, factoriesRaw, suppliersRaw, requestsRaw] = await Promise.all(
        ['clusters.json', 'factories.json', 'suppliers.json', 'requests.json'].map(fetchJson)
      );
      const factories = (asList(factoriesRaw, 'factories') || [])
        .map((f) => toPoint(f, 'factory'))
        .filter(Boolean);
      const suppliers = (asList(suppliersRaw, 'suppliers') || [])
        .map((s) => toPoint(s, 'supplier'))
        .filter(Boolean);
      const requests = (asList(requestsRaw, 'requests') || []).filter(
        (r) => r && typeof r === 'object'
      );
      let clusters = (asList(clustersRaw, 'clusters') || [])
        .map((c) => ({
          id: String(c?.id ?? ''),
          name: String(c?.name ?? c?.id ?? ''),
          city: String(c?.city ?? ''),
          lat: Number(c?.lat),
          lng: Number(c?.lng),
        }))
        .filter((c) => c.id && validCoord(c.lat, c.lng));
      if (clusters.length === 0) clusters = deriveClusters([...factories, ...suppliers]);
      return {
        loaded: factoriesRaw !== null && suppliersRaw !== null,
        clusters,
        factories,
        suppliers,
        requests,
      };
    })();
  }
  return dataPromise;
}

function activeLinks(data) {
  const fById = new Map(data.factories.map((f) => [f.id, f]));
  const sById = new Map(data.suppliers.map((s) => [s.id, s]));
  const links = new Map();
  for (const r of data.requests) {
    if (!ACTIVE.has(r.status)) continue;
    const f = fById.get(String(r.factory_id ?? ''));
    const s = sById.get(String(r.assigned_supplier_id ?? ''));
    if (!f || !s || f.cluster_id !== s.cluster_id) continue; // only draw flows inside one cluster
    const key = `${s.id}>${f.id}`;
    const prev = links.get(key);
    links.set(key, { from: s, to: f, count: (prev ? prev.count : 0) + 1 });
  }
  return [...links.values()];
}

/* ---------- DOM helpers ---------- */

function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function injectStyles() {
  if (document.getElementById('sparesetu-map-css')) return;
  const style = document.createElement('style');
  style.id = 'sparesetu-map-css';
  style.textContent = MAP_CSS;
  document.head.append(style);
}

/* ---------- panel rendering ---------- */

function scaleBar(scale) {
  const pxPerKm = scale / KM_PER_DEG;
  const options = [0.5, 1, 2, 5, 10, 20, 50];
  let km = options[0];
  for (const candidate of options) {
    if (candidate * pxPerKm <= 110) km = candidate;
  }
  const len = km * pxPerKm;
  const g = svgEl('g', { class: 'scale', transform: `translate(${PAD} ${VIEW_H - 18})` });
  g.append(svgEl('line', { x1: 0, y1: 0, x2: len, y2: 0 }));
  g.append(svgEl('line', { x1: 0, y1: -4, x2: 0, y2: 4 }));
  g.append(svgEl('line', { x1: len, y1: -4, x2: len, y2: 4 }));
  const label = svgEl('text', { x: 0, y: -8 });
  label.textContent = `${km} km`;
  g.append(label);
  return g;
}

function buildPanel(cluster, factories, suppliers, links, handlers) {
  const planeOf = (p) => project(p.lat, p.lng, cluster.lat, cluster.lng);
  const planeF = factories.map((f) => ({ item: f, p: planeOf(f) }));
  const planeS = suppliers.map((s) => ({ item: s, p: planeOf(s) }));
  const fit = fitView([{ x: 0, y: 0 }, ...planeF.map((x) => x.p), ...planeS.map((x) => x.p)]);

  const captionId = `cap-${cluster.id.replace(/[^A-Za-z0-9_-]/g, '')}`;
  const figure = el('figure', { class: 'map-panel', 'data-cluster': cluster.id });
  const caption = el(
    'figcaption',
    { id: captionId },
    `${cluster.name}${cluster.city ? ' · ' + cluster.city : ''} · ${factories.length} factories, ${suppliers.length} suppliers`
  );
  const svg = svgEl('svg', {
    viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
    role: 'group',
    'aria-labelledby': captionId,
    class: 'map-svg',
    focusable: 'false',
  });
  figure.append(caption, svg);

  svg.append(svgEl('rect', { x: 0, y: 0, width: VIEW_W, height: VIEW_H, class: 'map-bg' }));
  for (let i = 1; i < 4; i++) {
    const gx = (VIEW_W / 4) * i;
    const gy = (VIEW_H / 4) * i;
    svg.append(svgEl('line', { x1: gx, y1: 0, x2: gx, y2: VIEW_H, class: 'grat' }));
    svg.append(svgEl('line', { x1: 0, y1: gy, x2: VIEW_W, y2: gy, class: 'grat' }));
  }

  const pos = new Map();
  const hub = fit.toSvg({ x: 0, y: 0 });
  const hubG = svgEl('g', { class: 'hub', transform: `translate(${hub.x.toFixed(1)} ${hub.y.toFixed(1)})` });
  hubG.append(svgEl('circle', { r: 9, class: 'hub-ring' }), svgEl('circle', { r: 3, class: 'hub-dot' }));
  const hubTitle = svgEl('title');
  hubTitle.textContent = `${cluster.name} cluster centre`;
  hubG.prepend(hubTitle);

  // Flow layer sits under the nodes so dots stay on top.
  const flowLayer = svgEl('g', { class: 'flows' });
  for (const link of links) {
    const a = fit.toSvg(planeOf(link.from));
    const b = fit.toSvg(planeOf(link.to));
    const line = svgEl('line', {
      x1: a.x.toFixed(1),
      y1: a.y.toFixed(1),
      x2: b.x.toFixed(1),
      y2: b.y.toFixed(1),
      class: 'flow',
    });
    const t = svgEl('title');
    t.textContent = `${link.count} active request(s): ${link.from.name} to ${link.to.name}`;
    line.append(t);
    flowLayer.append(line);
  }

  const nodeLayer = svgEl('g', { class: 'nodes' });
  const nodeEls = [];
  const verifiedFactories = suppliers.filter((s) => s.verified === true);
  const info = (item) => {
    const isFactory = item.kind === 'factory';
    const dist = haversineKm({ lat: cluster.lat, lng: cluster.lng }, item);
    const rows = [
      ['Kind', isFactory ? 'Factory (buyer)' : KIND_LABEL[item.supplier_kind] || 'Supplier'],
      ['Cluster', cluster.name],
      ['Distance from cluster centre', `${dist.toFixed(1)} km`],
      ['Verified', isFactory ? 'Not applicable (buyer)' : item.verified === true ? 'Verified' : 'Not verified'],
    ];
    if (isFactory) {
      const nearest = verifiedFactories
        .map((s) => ({ s, d: haversineKm(item, s) }))
        .sort((x, y) => x.d - y.d)[0];
      rows.push([
        'Nearest verified supplier',
        nearest ? `${nearest.s.name}, ${nearest.d.toFixed(1)} km` : 'None in this cluster',
      ]);
    } else {
      const rel = Number(item.reliability_score);
      if (Number.isFinite(rel)) rows.push(['Reliability', `${Math.round(rel * 100)}%`]);
      const disp = Number(item.avg_dispatch_hours);
      if (Number.isFinite(disp)) rows.push(['Average dispatch', `${disp} h`]);
    }
    return { name: item.name, rows };
  };

  const addNode = (item, p, isFactory) => {
    const xy = fit.toSvg(p);
    pos.set(item.id, xy);
    const kindText = isFactory ? 'factory' : 'supplier';
    const state = isFactory ? '' : item.verified === true ? ' verified' : ' unverified';
    const g = svgEl('g', {
      class: `node ${isFactory ? 'node-factory' : 'node-supplier' + state}`,
      role: 'button',
      tabindex: '0',
      'aria-pressed': 'false',
      'aria-label': `${isFactory ? 'Factory' : 'Supplier'}: ${item.name}, ${cluster.name}. Press Enter for details.`,
      'data-id': item.id,
      transform: `translate(${xy.x.toFixed(1)} ${xy.y.toFixed(1)})`,
    });
    const title = svgEl('title');
    title.textContent = `${item.name} (${kindText})`;
    g.append(title);
    g.append(svgEl('circle', { r: 13, class: 'hit' }));
    g.append(svgEl('circle', { r: 11, class: 'halo' }));
    if (isFactory) {
      g.append(svgEl('circle', { r: 5, class: 'shape' }));
    } else {
      g.append(svgEl('polygon', { points: '0,-7 7,0 0,7 -7,0', class: 'shape' }));
    }
    g.addEventListener('click', () => handlers.select(g, item, info(item)));
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        handlers.select(g, item, info(item));
      } else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(ev.key)) {
        ev.preventDefault();
        const i = nodeEls.indexOf(g);
        const step = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : -1;
        const next = nodeEls[(i + step + nodeEls.length) % nodeEls.length];
        if (next) next.focus();
      } else if (ev.key === 'Escape') {
        handlers.clear();
      }
    });
    nodeEls.push(g);
    nodeLayer.append(g);
  };

  for (const f of planeF) addNode(f.item, f.p, true);
  for (const s of planeS) addNode(s.item, s.p, false);

  svg.append(flowLayer, hubG, nodeLayer, scaleBar(fit.scale));
  return { figure, nodeCount: nodeEls.length, linkCount: links.length };
}

/* ---------- mount ---------- */

/**
 * Draws the cluster map inside `root` (element or undefined for #map-root).
 * Returns a promise resolving to a small handle; safe to call twice.
 */
export async function mountClusterMap(root = document.getElementById('map-root')) {
  if (!root) return null;
  if (mounted.has(root)) return mounted.get(root).ready;

  const handle = { ready: null };
  mounted.set(root, handle);
  injectStyles();

  const grid = root.querySelector('[data-cluster-grid]');
  const card = root.querySelector('[data-map-card]');
  const status = root.querySelector('[data-map-status]');
  if (!grid) {
    handle.ready = Promise.resolve(null);
    return handle.ready;
  }

  let selected = null;
  const setStatus = (text) => {
    if (status) status.textContent = text;
  };
  const clear = () => {
    if (selected) {
      selected.node.setAttribute('aria-pressed', 'false');
      selected = null;
    }
    if (card) {
      card.replaceChildren(el('p', { class: 'muted' }, 'Select a dot to see its details.'));
    }
  };
  const select = (node, item, detail) => {
    if (selected) selected.node.setAttribute('aria-pressed', 'false');
    selected = { node, id: item.id };
    node.setAttribute('aria-pressed', 'true');
    if (!card) return;
    card.replaceChildren();
    card.append(el('h3', {}, detail.name));
    const dl = el('dl', { class: 'card-grid' });
    for (const [k, v] of detail.rows) {
      dl.append(el('dt', {}, k), el('dd', {}, v));
    }
    card.append(dl);
    const close = el('button', { type: 'button', class: 'card-close' }, 'Clear selection');
    close.addEventListener('click', () => {
      clear();
      const n = grid.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
      if (n) n.focus();
    });
    card.append(close);
  };

  handle.ready = (async () => {
    try {
      const data = await loadMapData();
      grid.replaceChildren();
      if (!data.loaded) {
        setStatus('Map data is not available yet. Generate web/data from data/synthetic, then reload.');
        return handle;
      }
      const links = activeLinks(data);
      let nodes = 0;
      let drawnLinks = 0;
      for (const cluster of data.clusters) {
        const fs = data.factories.filter((f) => f.cluster_id === cluster.id);
        const ss = data.suppliers.filter((s) => s.cluster_id === cluster.id);
        const cLinks = links.filter((l) => l.to.cluster_id === cluster.id);
        const panel = buildPanel(cluster, fs, ss, cLinks, { select, clear });
        grid.append(panel.figure);
        nodes += panel.nodeCount;
        drawnLinks += panel.linkCount;
      }
      setStatus(
        `${data.factories.length} factories and ${data.suppliers.length} suppliers plotted. ` +
          `${drawnLinks} active request flow(s) shown. Panels are each scaled to their own cluster.`
      );
      if (nodes === 0) setStatus('No plottable factories or suppliers in the data.');
      return handle;
    } catch (err) {
      setStatus('The map could not be drawn. Reload the page to try again.');
      return handle;
    }
  })();
  return handle.ready;
}

/* ---------- landing counter ---------- */

function showNumber(node, target) {
  // Write the real value synchronously so a tile can never stall on a dash.
  if (target === null) {
    node.textContent = '\u2014';
    return;
  }
  node.textContent = target.toLocaleString('en-IN');
  node.classList.add('is-in');
}

/** Fills [data-counter] tiles inside [data-live-counter] from web/data. */
export async function mountLiveCounter(scope = document) {
  const section = scope.querySelector('[data-live-counter]');
  if (!section || mounted.has(section)) return null;
  mounted.set(section, true);
  injectStyles();
  const data = await loadMapData();
  const values = data.loaded
    ? {
        factories: data.factories.length,
        suppliers_verified: data.suppliers.filter((s) => s.verified === true).length,
        requests_active: data.requests.filter((r) => ACTIVE.has(r.status)).length,
        parts_delivered: data.requests.filter((r) => DONE.has(r.status)).length,
      }
    : {};
  for (const node of section.querySelectorAll('[data-counter]')) {
    const key = node.getAttribute('data-counter');
    const value = Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
    showNumber(node, value);
  }
  const note = section.querySelector('[data-counter-note]');
  if (note) {
    note.textContent = data.loaded
      ? 'Live feed view of the synthetic snapshot in web/data. Demo figures, not real operations.'
      : 'Snapshot not loaded yet, so the counters show dashes.';
  }
  return values;
}

/* ---------- styles (injected once, so router and standalone pages match) ---------- */

const MAP_CSS = `
.map-root{max-width:1100px;margin:0 auto;padding:28px 16px 48px;color:var(--color-text,#f1f5f1)}
.map-root .eyebrow{margin:0;color:var(--color-accent,#3ddc84);font-size:13px;letter-spacing:.08em;text-transform:uppercase}
.num.is-in{animation:sparesetu-fade .6s ease-out}
@keyframes sparesetu-fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.num.is-in{animation:none}}
.map-root h2{margin:6px 0 8px;font-size:clamp(22px,4vw,30px)}
.map-intro{margin:0 0 18px;color:var(--color-muted,#a9b8a9);max-width:72ch}
.map-layout{display:grid;gap:16px;grid-template-columns:minmax(0,1fr) 300px;align-items:start}
@media (max-width:840px){.map-layout{grid-template-columns:minmax(0,1fr)}}
.map-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
.map-panel{margin:0;background:var(--color-surface,#0c110c);border:1px solid var(--color-line,#24352a);border-radius:12px;padding:10px;min-width:0}
.map-panel figcaption{font-weight:600;font-size:14px;color:var(--ink-700,#d5e0d5);margin:0 0 6px}
.map-svg{width:100%;height:auto;display:block}
.map-bg{fill:#050805}
.grat{stroke:#14201a;stroke-width:1}
.hub-ring{fill:none;stroke:#3ddc84;stroke-opacity:.5;stroke-dasharray:2 3}
.hub-dot{fill:#3ddc84}
.scale line{stroke:#a9b8a9;stroke-width:1.5}
.scale text{fill:#a9b8a9;font-size:11px;font-family:system-ui,sans-serif}
.node{cursor:pointer;outline:none}
.node .hit{fill:transparent}
.node .halo{fill:none;stroke:#3ddc84;stroke-width:2;opacity:0;transition:opacity .15s}
.node:hover .halo{opacity:.5}
.node:focus-visible .halo,.node[aria-pressed="true"] .halo{opacity:1}
.node-factory .shape{fill:#7ef0b0;stroke:#050805;stroke-width:1.5}
.node-supplier .shape{stroke:#050805;stroke-width:1.5}
.node-supplier.verified .shape{fill:#3ddc84}
.node-supplier.unverified .shape{fill:#ffb020}
.flow{stroke:#3ddc84;stroke-width:1.8;stroke-dasharray:6 5;stroke-linecap:round;opacity:.9;animation:sparesetu-flow 1.1s linear infinite}
@keyframes sparesetu-flow{to{stroke-dashoffset:-11}}
@media (prefers-reduced-motion: reduce){.flow{animation:none}}
.map-legend{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:8px 16px;font-size:13px;color:var(--color-muted,#a9b8a9)}
.map-legend li{display:flex;align-items:center;gap:6px}
.map-legend .lg-factory{fill:#7ef0b0}
.map-legend .lg-verified{fill:#3ddc84}
.map-legend .lg-unverified{fill:#ffb020}
.map-legend .lg-flow{stroke:#3ddc84;stroke-width:2;stroke-dasharray:5 4}
.map-legend .lg-hub{fill:#3ddc84}
.map-status{margin:10px 0 0;font-size:13px;color:var(--color-muted,#a9b8a9)}
.map-card{background:var(--color-surface,#0c110c);border:1px solid var(--color-line,#24352a);border-radius:12px;padding:16px;position:sticky;top:12px}
.map-card h3{margin:0 0 10px;font-size:18px;color:var(--color-text,#f1f5f1)}
.map-card .muted{color:var(--color-muted,#a9b8a9);margin:0;font-size:14px}
.card-grid{display:grid;grid-template-columns:1fr;gap:4px 0;margin:0}
.card-grid dt{font-size:12px;color:var(--color-muted,#a9b8a9);margin-top:10px;text-transform:uppercase;letter-spacing:.04em}
.card-grid dd{margin:2px 0 0;font-size:15px;color:var(--color-text,#f1f5f1)}
.card-close{margin-top:14px;background:transparent;color:var(--color-link,#7ef0b0);border:1px solid var(--color-line,#24352a);border-radius:8px;padding:8px 12px;font:inherit;font-size:13px;cursor:pointer}
.card-close:focus-visible,.node:focus-visible{outline:2px solid #3ddc84;outline-offset:2px}
`;

/* ---------- route entry ---------- */

/**
 * Router entry (views/map.html): draws the cluster map and fills any live counters inside `root`.
 * Returns a teardown; the map keeps its per-root state, so calling again on a fresh root is safe.
 */
export function mountMap(root = document.getElementById('map-root')) {
  if (!root) return () => {};
  mountClusterMap(root).catch((err) => console.error('SpareSetu cluster map failed:', err));
  mountLiveCounter(root).catch((err) => console.error('SpareSetu live counter failed:', err));
  return () => {};
}

/* ---------- auto start ---------- */

function autoStart() {
  if (document.getElementById('map-root')) mountClusterMap();
  if (document.querySelector('[data-live-counter]')) mountLiveCounter();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', autoStart);
} else {
  autoStart();
}
