// v8-factory3d.js: pinned scroll section that hosts the clay factory scene (web/js/factory3d.js).
// Owner: visual agent v8. Vanilla ES module, no libraries.
//
// Lifecycle
//   - The section is bound to the scene with SpareSetuScroll.bindScene(section, proxy). The proxy
//     forwards setProgress(p) to whichever stage is mounted, and keeps the last value so a remount
//     resumes at the same point in the scroll.
//   - An IntersectionObserver on the section mounts the stage when the section enters the viewport
//     and disposes it (renderer, geometry, listeners) when the section leaves.
//   - No WebGL: mountFactory returns an inert stage that leaves the poster (.scene-fallback) in place.
//     If the module itself fails to load, the poster is added here.
//
// Captions: three overlays appear at progress 0.2 (the line), 0.5 (the stock), 0.8 (the delivery).
// Thresholds come from data-at on each caption, so they can be changed in the markup.

const FACTORY_MODULE = '../js/factory3d.js';
const SECTION_SELECTOR = '.v8-factory3d';
const CAPTION_SELECTOR = '.v8-factory3d__caption';
const STAGE_SELECTOR = '.v8-factory3d__stage';
const DEFAULT_LABEL = 'Clay-style 3D factory: a conveyor line, stacked stock crates and a delivery bay';

let factoryModulePromise = null;

function loadFactoryModule() {
  if (!factoryModulePromise) {
    factoryModulePromise = import(FACTORY_MODULE);
    // Keep the rejection from being unhandled; callers check the result themselves.
    factoryModulePromise.catch(() => {});
  }
  return factoryModulePromise;
}

function clamp01(v) {
  const n = Number(v);
  if (!isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

// Reads the caption thresholds from data-at. Falls back to the contract values.
const DEFAULT_THRESHOLDS = [0.2, 0.5, 0.8];

function readCaptions(section) {
  const nodes = Array.prototype.slice.call(section.querySelectorAll(CAPTION_SELECTOR));
  return nodes.map((el, i) => {
    const at = parseFloat(el.getAttribute('data-at'));
    return { el, at: isFinite(at) ? clamp01(at) : (DEFAULT_THRESHOLDS[i] !== undefined ? DEFAULT_THRESHOLDS[i] : 1) };
  });
}

function showPoster(inst) {
  const container = inst.stageEl;
  if (!container || container.querySelector('.scene-fallback')) return;
  container.classList.add('scene3d--fallback');
  const poster = document.createElement('div');
  poster.className = 'scene-fallback';
  poster.setAttribute('role', 'img');
  poster.setAttribute('aria-label', inst.label);
  const text = document.createElement('span');
  text.className = 'scene-fallback__label';
  text.textContent = inst.label;
  poster.appendChild(text);
  container.appendChild(poster);
}

// Removes everything a stage left behind, so a remount starts from a clean container.
function clearContainer(container) {
  if (!container) return;
  container.querySelectorAll('.scene-fallback').forEach((n) => n.remove());
  container.querySelectorAll('canvas').forEach((n) => n.remove());
  container.classList.remove('scene3d', 'scene3d--fallback');
}

function applyCaptions(inst, p) {
  for (let i = 0; i < inst.captions.length; i++) {
    const c = inst.captions[i];
    const on = p >= c.at;
    c.el.classList.toggle('is-on', on);
  }
}

function mountStage(inst) {
  if (inst.stage || !inst.mod || !inst.visible) return;
  try {
    const stage = inst.mod.mountFactory(inst.stageEl, {
      scroll: inst.progress,
      bindScroll: false, // progress comes from bindScene, not from the stage's own listener
      introOnEnter: true,
      label: inst.label,
    });
    inst.stage = stage || null;
  } catch (err) {
    inst.stage = null;
  }
  if (!inst.stage) showPoster(inst);
  if (inst.stage && typeof inst.stage.setProgress === 'function') {
    inst.stage.setProgress(inst.progress);
  }
}

function unmountStage(inst) {
  const stage = inst.stage;
  inst.stage = null;
  if (stage && typeof stage.dispose === 'function') {
    try { stage.dispose(); } catch (err) { /* a failed dispose must not break the page */ }
  }
  clearContainer(inst.stageEl);
}

function ensureMounted(inst) {
  if (inst.stage || inst.loading) return;
  if (!inst.visible) return;
  if (!inst.mod) {
    inst.loading = true;
    loadFactoryModule().then((mod) => {
      inst.loading = false;
      inst.mod = mod;
      if (!inst.visible) return; // left the viewport while the module was loading
      mountStage(inst);
    }, () => {
      inst.loading = false;
      showPoster(inst);
    });
    return;
  }
  mountStage(inst);
}

function ensureUnmounted(inst) {
  unmountStage(inst);
}

// The proxy that SpareSetuScroll.bindScene drives. It survives mounts and unmounts.
function makeSceneProxy(inst) {
  return {
    setProgress(p) {
      inst.progress = clamp01(p);
      applyCaptions(inst, inst.progress);
      if (inst.stage && typeof inst.stage.setProgress === 'function') {
        try { inst.stage.setProgress(inst.progress); } catch (err) { /* keep the page alive */ }
      }
      return inst.progress;
    },
    get progress() { return inst.progress; },
  };
}

function bindProgress(inst) {
  const api = window.SpareSetuScroll;
  if (api && typeof api.bindScene === 'function') {
    api.bindScene(inst.section, inst.proxy);
    return;
  }
  // scroll.js not loaded: compute the same section progress it would.
  let ticking = false;
  const compute = () => {
    ticking = false;
    const rect = inst.section.getBoundingClientRect();
    const vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 1;
    const range = Math.max(1, rect.height - vh);
    inst.proxy.setProgress(-rect.top / range);
  };
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame ? window.requestAnimationFrame(compute) : setTimeout(compute, 16);
  }, { passive: true });
  compute();
}

function setupSection(section) {
  if (section.__v8Factory3d) return section.__v8Factory3d;
  const stageEl = section.querySelector(STAGE_SELECTOR);
  if (!stageEl) return null;

  const inst = {
    section,
    stageEl,
    label: section.getAttribute('data-label') || stageEl.getAttribute('aria-label') || DEFAULT_LABEL,
    captions: readCaptions(section),
    progress: 0,
    visible: false,
    loading: false,
    stage: null,
    mod: null,
    proxy: null,
    io: null,
  };
  inst.proxy = makeSceneProxy(inst);
  section.__v8Factory3d = inst;

  bindProgress(inst);
  applyCaptions(inst, 0);

  if (typeof IntersectionObserver === 'function') {
    inst.io = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      inst.visible = !!entry.isIntersecting;
      if (inst.visible) ensureMounted(inst);
      else ensureUnmounted(inst);
    }, { threshold: 0 });
    inst.io.observe(section);
  } else {
    // No IntersectionObserver: mount once and keep the stage.
    inst.visible = true;
    ensureMounted(inst);
  }
  return inst;
}

// Wires every section under root once. Safe to call again after the router renders a view.
export function initV8Factory3d(root = document) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const found = [];
  if (root.matches && root.matches(SECTION_SELECTOR)) found.push(root);
  root.querySelectorAll(SECTION_SELECTOR).forEach((el) => found.push(el));
  const out = [];
  found.forEach((el) => {
    const inst = setupSection(el);
    if (inst) out.push(inst);
  });
  return out;
}

if (typeof window !== 'undefined') {
  window.SpareSetuV8Factory3d = { init: initV8Factory3d };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initV8Factory3d(document));
  } else {
    initV8Factory3d(document);
  }
}
