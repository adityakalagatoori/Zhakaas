// v9-parts3d.js: pinned section showing one clay spare part at a time, turned 360 degrees by scroll.
// Uses mountPartsScene (scene3d.js, read-only) with a single part. The part's holder sits under a
// pivot group that this module spins from scroll progress (0 to 1 maps to 0 to 360 degrees).
// Switching parts disposes the old stage before mounting the new one.
// Reduced motion: no pin, no scroll turn, the part is static and chosen from a select menu.
// Spec values are synthetic demo data.
import * as THREE from '../vendor/three/three.module.min.js';
import { mountPartsScene } from '../js/scene3d.js';
import { PART_NAMES, PART_LABELS } from '../js/parts3d.js';

const STATIC_PROGRESS = 0.12; // about 43 degrees: shows the part in three-quarter view

// Synthetic spec cards. Not catalogue data.
export const PART_SPECS = {
  bearing: { code: 'BRG-6204', bore: '20 mm', width: '14 mm', use: 'Motor shafts, conveyor idlers, fans' },
  belt: { code: 'VBT-A42', bore: '24 mm pulley bore', width: '13 mm belt top width', use: 'Fan and compressor drives' },
  sensor: { code: 'PRX-M12-N', bore: '12 mm sensing face', width: '12 mm body (M12)', use: 'Detecting metal parts on lines' },
  valve: { code: 'SOL-5/2-14', bore: '6 mm orifice', width: '30 mm body', use: 'Pneumatic cylinder control, packaging lines' },
  motor: { code: 'MTR-1.5K', bore: '28 mm shaft', width: '160 mm frame length', use: 'Pumps, fans, conveyor drives' },
  gearbox: { code: 'GBX-P2-40', bore: '25 mm output bore', width: '85 mm housing', use: 'Mixers, conveyor and winch drives' },
  oring: { code: 'ORG-35x2.6', bore: '35 mm inner diameter', width: '2.62 mm cross-section', use: 'Hydraulic flange and port seals' },
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const $ = (root, role) => root.querySelector(`[data-role="${role}"]`);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// mountV9Parts3d(root): wires the section. Returns { select(name), destroy() }.
export function mountV9Parts3d(root = document.getElementById('v9-parts3d')) {
  if (!root) return null;
  const refs = {
    track: $(root, 'track'),
    items: $(root, 'items'),
    list: $(root, 'list'),
    canvas: $(root, 'canvas'),
    turn: $(root, 'turn'),
    angle: $(root, 'angle'),
    card: $(root, 'card'),
    select: $(root, 'select'),
    selectWrap: $(root, 'select-wrap'),
    turnWrap: $(root, 'turn-wrap'),
  };
  const missing = Object.keys(refs).filter((k) => !refs[k]);
  if (missing.length) throw new Error(`mountV9Parts3d: missing markup for ${missing.join(', ')}`);

  const reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const prefersReduced = () => !!(reduceMQ && reduceMQ.matches);

  let active = PART_NAMES[0];
  let mode = 'pinned';
  let progress = 0;
  let stage = null;
  let pivot = null;
  let frame = 0;
  let destroyed = false;

  // ---- list and select (built from PART_NAMES so the markup has one source) ----
  const itemButtons = new Map();
  PART_NAMES.forEach((name, i) => {
    const li = el('li');
    const btn = el('button', 'v9-parts3d__item');
    btn.type = 'button';
    btn.dataset.part = name;
    btn.appendChild(el('span', 'v9-parts3d__num', String(i + 1)));
    const text = el('span', 'v9-parts3d__item-text');
    text.appendChild(el('span', 'v9-parts3d__item-name', PART_LABELS[name]));
    text.appendChild(el('span', 'v9-parts3d__item-code', PART_SPECS[name].code));
    btn.appendChild(text);
    btn.addEventListener('click', () => choose(name, { jump: true, focus: false }));
    li.appendChild(btn);
    refs.items.appendChild(li);
    itemButtons.set(name, btn);

    const opt = el('option', null, PART_LABELS[name]);
    opt.value = name;
    refs.select.appendChild(opt);
  });

  const onListKey = (e) => {
    const idx = PART_NAMES.indexOf(active);
    const n = PART_NAMES.length;
    const targets = { ArrowDown: idx + 1, ArrowRight: idx + 1, ArrowUp: idx - 1, ArrowLeft: idx - 1, Home: 0, End: n - 1 };
    if (!(e.key in targets)) return;
    e.preventDefault();
    const next = PART_NAMES[((targets[e.key] % n) + n) % n];
    choose(next, { jump: true, focus: true });
  };
  refs.list.addEventListener('keydown', onListKey);
  refs.select.addEventListener('change', () => choose(refs.select.value, { jump: false, focus: false }));

  // ---- card ----
  function renderCard(name) {
    const spec = PART_SPECS[name];
    const idx = PART_NAMES.indexOf(name) + 1;
    refs.card.replaceChildren();
    refs.card.appendChild(el('p', 'v9-parts3d__kicker', `Part ${idx} of ${PART_NAMES.length} / ${spec.code}`));
    refs.card.appendChild(el('h3', 'v9-parts3d__card-title', PART_LABELS[name]));
    const dl = el('dl', 'v9-parts3d__spec');
    [['Bore', spec.bore], ['Width', spec.width], ['Typical use', spec.use]].forEach(([k, v]) => {
      const row = el('div');
      row.appendChild(el('dt', null, k));
      row.appendChild(el('dd', null, v));
      dl.appendChild(row);
    });
    refs.card.appendChild(dl);
    refs.card.appendChild(el('p', 'v9-parts3d__note', 'Synthetic demo values for layout testing. Not a catalogue spec.'));
  }

  // ---- turn readout ----
  function showAngle(p) {
    const deg = Math.round(p * 360) % 360;
    refs.turn.value = String(Math.round(p * 360));
    refs.angle.textContent = `${deg}\u00b0`;
  }

  // Progress 0..1 turns the part 0..360 degrees and feeds the 3D stage.
  function applyProgress(p) {
    progress = clamp01(p);
    if (pivot) pivot.rotation.y = progress * Math.PI * 2;
    if (stage) stage.setProgress(progress);
    showAngle(progress);
  }

  // Scroll progress across the pinned track: 0 at its top edge, 1 at its bottom edge.
  function trackProgress() {
    const range = refs.track.offsetHeight - window.innerHeight;
    if (range <= 0) return 0;
    return clamp01(-refs.track.getBoundingClientRect().top / range);
  }

  function scrollToProgress(p) {
    const range = refs.track.offsetHeight - window.innerHeight;
    const top = refs.track.getBoundingClientRect().top + window.pageYOffset + p * range;
    window.scrollTo({ top, behavior: prefersReduced() ? 'auto' : 'smooth' });
  }

  // ---- stage lifecycle: one part mounted at a time, disposed on switch ----
  function disposeStage() {
    if (stage) stage.dispose();
    stage = null;
    pivot = null;
    refs.canvas.querySelectorAll('.scene-fallback').forEach((n) => n.remove());
    refs.canvas.replaceChildren();
  }

  function mountStage() {
    disposeStage();
    const name = active;
    const isStatic = mode === 'static';
    stage = mountPartsScene(refs.canvas, {
      parts: [name],
      scroll: isStatic ? STATIC_PROGRESS : progress,
      bindScroll: false,
      introOnEnter: !isStatic,
      label: `3D clay model of ${PART_LABELS[name]}${isStatic ? ', static view' : ', turns with scroll'}`,
    });
    // Attach a pivot between the rig and the holder so the part can spin 360 degrees about Y.
    if (stage.available && stage.scene) {
      const holder = stage.scene.getObjectByName(`holder-${name}`);
      if (holder && holder.parent) {
        pivot = new THREE.Group();
        pivot.name = 'v9-spin';
        holder.parent.add(pivot);
        pivot.add(holder);
      }
    }
    applyProgress(isStatic ? STATIC_PROGRESS : progress);
  }

  // choose(name): makes a part active. "jump" resets the turn to the start and scrolls the track there.
  function choose(name, { jump, focus }) {
    if (destroyed || !PART_NAMES.includes(name)) return;
    const changed = name !== active;
    active = name;
    for (const [n, btn] of itemButtons) {
      const on = n === name;
      btn.setAttribute('aria-current', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    }
    refs.select.value = name;
    renderCard(name);
    if (focus) itemButtons.get(name).focus();
    if (jump && mode === 'pinned') {
      progress = 0;
      if (window.pageYOffset > 0 || trackProgress() > 0) scrollToProgress(0);
    }
    if (changed || jump || !stage) mountStage();
  }

  // ---- scroll binding (pinned mode only) ----
  function onScroll() {
    if (mode !== 'pinned' || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!destroyed && mode === 'pinned') applyProgress(trackProgress());
    });
  }

  // Turn slider scrubs the page in pinned mode and sets the view directly in static mode.
  refs.turn.addEventListener('input', () => {
    const p = clamp01(Number(refs.turn.value) / 360);
    if (mode === 'pinned') scrollToProgress(p);
    else applyProgress(p);
  });

  function setMode(next) {
    mode = next;
    root.classList.toggle('v9-parts3d--static', next === 'static');
    refs.list.hidden = next === 'static';
    refs.turnWrap.hidden = next === 'static';
    refs.selectWrap.hidden = next !== 'static';
    if (next === 'pinned') progress = trackProgress();
    mountStage();
  }

  const onReduceChange = (e) => setMode(e.matches ? 'static' : 'pinned');
  if (reduceMQ && reduceMQ.addEventListener) reduceMQ.addEventListener('change', onReduceChange);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);

  // Initial state
  const initialStatic = prefersReduced();
  mode = initialStatic ? 'static' : 'pinned';
  root.classList.toggle('v9-parts3d--static', initialStatic);
  refs.list.hidden = initialStatic;
  refs.turnWrap.hidden = initialStatic;
  refs.selectWrap.hidden = !initialStatic;
  if (!initialStatic) progress = trackProgress();
  choose(active, { jump: false, focus: false });

  return {
    select(name) { choose(name, { jump: true, focus: false }); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (reduceMQ && reduceMQ.removeEventListener) reduceMQ.removeEventListener('change', onReduceChange);
      refs.list.removeEventListener('keydown', onListKey);
      disposeStage();
      root.classList.remove('v9-parts3d--static');
    },
  };
}

// Auto-mount when the section is already in the page; hosts that inject the markup later call mountV9Parts3d().
let autoInstance = null;
function autoMount() {
  const root = document.getElementById('v9-parts3d');
  if (root && !autoInstance) autoInstance = mountV9Parts3d(root);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount);
else autoMount();
