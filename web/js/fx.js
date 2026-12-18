/*
 * SpareSetu page effects wiring. One module, used by every page (shell views, standalone pages,
 * and the landing page). It adds no new engine: scroll motion comes from js/scroll.js
 * (SpareSetuScroll.initScroll) and the floating 3D parts come from js/scene3d.js (mountPartsScene).
 *
 *   mountPageFx(root, { route })
 *     1. background layer: soft gradient blobs and a grid (fixed, behind content)
 *     2. floating 3D parts: one Three.js scene, skipped when <body data-fx-float="off">
 *        (no WebGL leaves the CSS poster glow in place)
 *     3. section decoration: a parallax blob inside each section, reveals, tilt on cards,
 *        count-up on static numbers, press motion (CSS in css/fx.css)
 *     4. pinned story: a 3-step story card for routes listed in STORIES
 *   Safe to call again after the router renders a new view; each piece is wired once.
 *   Reduced motion: scene3d keeps the model static, CSS stops drift and lift, and the
 *   pinned story stacks instead of pinning.
 * All copy is synthetic and process-level. No numbers are invented here.
 */
import { mountPartsScene } from './scene3d.js';

const win = window;
const doc = document;

const STORIES = {
  home: {
    eyebrow: 'How a request moves',
    title: 'From a line stoppage to a delivered part',
    lede: 'Three steps, the same path for every factory, dealer and repair shop.',
    steps: [
      { title: 'Raise the need', body: 'Describe the part, the machine and the urgency. Voice or form, in any supported language.' },
      { title: 'Match nearby supply', body: 'Verified suppliers near the plant are ranked by fit, distance and stock signal.' },
      { title: 'Track to delivery', body: 'The accepted offer is dispatched and followed until the part reaches the line.' },
    ],
  },
  factory: {
    eyebrow: 'For the factory',
    title: 'Raise a request and follow it',
    lede: 'The factory side keeps every need, match and dispatch in one place.',
    steps: [
      { title: 'Describe the part', body: 'Name the machine, the part and the quantity. Attach a photo if one helps the supplier.' },
      { title: 'Compare the offers', body: 'Matched suppliers appear with their fit, lead time and verification status.' },
      { title: 'Accept and receive', body: 'Accept one offer. Its dispatch status stays visible until receipt is confirmed.' },
    ],
  },
  supplier: {
    eyebrow: 'For the supplier',
    title: 'Answer a request with a clear offer',
    lede: 'Suppliers see the requests that fit their stock and reply in a few steps.',
    steps: [
      { title: 'Keep stock current', body: 'Add or import your stock list so matching uses what you can really ship.' },
      { title: 'Review the request', body: 'Each request shows the part, the site and the time it is needed by.' },
      { title: 'Send the offer', body: 'Quote a price and lead time. The factory accepts or asks for another option.' },
    ],
  },
  ops: {
    eyebrow: 'For operations',
    title: 'Watch the flow and act on exceptions',
    lede: 'Ops sees requests as they move and where they stall.',
    steps: [
      { title: 'Read the flow', body: 'Requests raised, matched and delivered over the chosen window.' },
      { title: 'Spot the stall', body: 'Requests with no match or a late dispatch are flagged for a person to look at.' },
      { title: 'Act on the exception', body: 'Reassign, re-run the match or contact a supplier from the same screen.' },
    ],
  },
  map: {
    eyebrow: 'Where things are',
    title: 'See suppliers and factories on one map',
    lede: 'Locations are shown as they were loaded. Select a point to read its details.',
    steps: [
      { title: 'Find the plant', body: 'Factories and their clusters are placed on the map first.' },
      { title: 'Find the supply', body: 'Verified and unverified suppliers are shown with their own markers.' },
      { title: 'Follow the route', body: 'Dashed lines show the planned path from supplier to factory.' },
    ],
  },
};

const DECOR_MAX = 60;      // cap on reveal and tilt wiring per render, keeps long pages light
const PARTS = ['bearing', 'gearbox', 'belt'];

function el(tag, attrs = {}, children = []) {
  const n = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) n.append(c);
  return n;
}

/* 1. Background layer: blobs and grid */
function ensureBackground() {
  if (doc.querySelector('.fx-bg')) return;
  const bg = el('div', { class: 'fx-bg', 'aria-hidden': 'true' }, [
    el('div', { class: 'fx-grid' }),
    el('span', { class: 'fx-blob fx-blob--a' }, [el('span', { class: 'fx-blob__body' })]),
    el('span', { class: 'fx-blob fx-blob--b' }, [el('span', { class: 'fx-blob__body' })]),
    el('span', { class: 'fx-blob fx-blob--c' }, [el('span', { class: 'fx-blob__body' })]),
  ]);
  doc.body.prepend(bg);
}

/* 2. Floating 3D parts: one scene per document */
function ensureFloat() {
  if (doc.body.getAttribute('data-fx-float') === 'off') return;
  if (doc.querySelector('.fx-float')) return;
  const host = el('div', { class: 'fx-float', 'aria-hidden': 'true' });
  doc.body.prepend(host);
  try {
    mountPartsScene(host, { parts: PARTS, bindScroll: false, introOnEnter: true, label: 'Floating spare parts' });
  } catch (err) {
    // No WebGL or a scene error: the CSS poster glow stays in place.
    if (win.console) win.console.info('fx: floating parts skipped', err && err.message);
  }
}

/* 3. Section decoration, reveals, tilt, counters */
function decorate(scope) {
  let count = 0;
  const sections = scope.querySelectorAll('section:not(.fx-story)');
  sections.forEach((sec) => {
    if (sec.querySelector(':scope > .fx-deco')) return;
    sec.classList.add('fx-host');
    sec.prepend(el('span', { class: 'fx-deco', 'aria-hidden': 'true', 'data-parallax': '0.12' },
      [el('span', { class: 'fx-deco__blob' })]));
  });

  const targets = scope.querySelectorAll('section:not(.fx-story), .card, .kpi, .panel');
  targets.forEach((node) => {
    if (count >= DECOR_MAX || node.hasAttribute('data-reveal')) return;
    if (node.closest('.fx-story, .fx-bg, .fx-float')) return;
    node.setAttribute('data-reveal', 'up');
    const siblings = node.parentElement ? node.parentElement.children.length : 1;
    const index = node.parentElement ? Array.prototype.indexOf.call(node.parentElement.children, node) : 0;
    if (siblings > 1 && index < 6) node.setAttribute('data-delay', String(index * 60));
    if (node.classList.contains('card') && !node.hasAttribute('data-parallax')) node.classList.add('tilt');
    count += 1;
  });

  scope.querySelectorAll('.kpi-value, [data-kpi-value]').forEach((node) => {
    if (node.hasAttribute('data-count-to')) return;
    const m = /^(\D*?)(\d[\d,]*)(\D*)$/.exec((node.textContent || '').trim());
    if (!m) return;
    node.setAttribute('data-count-to', m[2].replace(/,/g, ''));
    if (m[1]) node.setAttribute('data-prefix', m[1]);
    if (m[3]) node.setAttribute('data-suffix', m[3]);
  });
}

/* 4. Pinned story card for routes in STORIES */
function ensureStory(scope, route) {
  const cfg = STORIES[route];
  if (!cfg || scope.querySelector('[data-fx-story]')) return;
  const titleId = `fx-story-${route}`;
  const stepEls = cfg.steps.map((s, i) => el('article', { class: 'pin-step fx-card' }, [
    el('span', { class: 'fx-step-no', 'aria-hidden': 'true', text: String(i + 1) }),
    el('h3', { text: s.title }),
    el('p', { text: s.body }),
  ]));
  const section = el('section', {
    class: 'fx-story pin-story container',
    'data-fx-story': route,
    'data-pin-story': '',
    'data-pin-steps': String(cfg.steps.length),
    'aria-labelledby': titleId,
  }, [
    el('header', { class: 'fx-story__head' }, [
      el('p', { class: 'fx-story__eyebrow', text: cfg.eyebrow }),
      el('h2', { class: 'fx-story__title', id: titleId, text: cfg.title }),
      el('p', { class: 'fx-story__lede', text: cfg.lede }),
    ]),
    el('div', { class: 'pin-stage' }, [el('span', { class: 'pin-rail', 'aria-hidden': 'true' }), ...stepEls]),
  ]);
  const target = scope.nodeType === 9 ? (doc.querySelector('main') || doc.body) : scope;
  target.append(section);
}

export function mountPageFx(root = doc, opts = {}) {
  const scope = root && root.querySelector ? root : doc;
  const route = opts.route || doc.body.getAttribute('data-fx-page') || '';
  try {
    ensureBackground();
    ensureFloat();
    decorate(scope);
    ensureStory(scope, route);
  } catch (err) {
    if (win.console) win.console.warn('fx: page effects partly skipped', err);
  }
  if (win.SpareSetuScroll && typeof win.SpareSetuScroll.initScroll === 'function') {
    win.SpareSetuScroll.initScroll(scope);
  }
  return true;
}

// Standalone pages: mount once the DOM is ready (module scripts run after parsing).
if (doc.body && doc.body.hasAttribute('data-fx-page')) mountPageFx(doc);
