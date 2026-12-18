/* SpareSetu v1 hero behaviour. Vanilla ES module, no libraries.

   Exports:
     initHero(root = document) -> destroy()   wires every [data-v1-hero] under root once
   Also sets window.SpareSetuHeroV1 = { init, destroy } for the router.

   Scroll drives four custom properties on the hero (see v1-hero.css):
     --v1-p     scroll progress 0..1 through the hero
     --v1-rot   bearing rotation in degrees
     --v1-rise  bearing lift in px (negative = up)

   Uses window.SpareSetuScene3D if it exposes mount(container, opts) and that
   returns true. Otherwise the CSS clay bearing is shown.
   Reveals come from window.SpareSetuScroll.initScroll (scroll.js), if present.
   Reduced motion: no scroll listener, static pose, everything visible. */

const win = typeof window !== 'undefined' ? window : null;

const ROT_RANGE = 220;   // degrees of bearing spin across the hero
const RISE_RANGE = 70;   // px the bearing lifts across the hero

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function reducedMotion() {
  return !!(win && win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function tryScene3D(stage, hero) {
  const scene = win && win.SpareSetuScene3D;
  if (!scene || typeof scene.mount !== 'function') return false;
  try {
    return scene.mount(stage, { kind: 'bearing', hero }) === true;
  } catch (err) {
    return false;
  }
}

function setVars(hero, p, bearing) {
  hero.style.setProperty('--v1-p', p.toFixed(4));
  if (bearing) {
    // Pose at rest (p = 0) sits slightly tilted; scroll spins it and lifts it.
    hero.style.setProperty('--v1-rot', (-12 + p * ROT_RANGE).toFixed(2) + 'deg');
    hero.style.setProperty('--v1-rise', (-p * RISE_RANGE).toFixed(2) + 'px');
  }
}

function setupHero(hero, scope) {
  hero.classList.add('is-js');

  if (win && win.SpareSetuScroll && typeof win.SpareSetuScroll.initScroll === 'function') {
    try { win.SpareSetuScroll.initScroll(scope); } catch (err) { /* reveals fall back to visible */ }
  }

  const stage = hero.querySelector('[data-v1-stage]');
  const bearing = hero.querySelector('[data-v1-bearing]');
  const usingScene = !!(stage && tryScene3D(stage, hero));
  if (usingScene && bearing) bearing.hidden = true;

  // Reduced motion: static pose, no listeners.
  if (reducedMotion()) {
    setVars(hero, 0.35, !usingScene);
    hero.classList.add('is-static');
    return () => {};
  }

  let frame = 0;
  let last = -1;

  const update = () => {
    frame = 0;
    const rect = hero.getBoundingClientRect();
    const span = Math.max(1, rect.height + (win.innerHeight || 1));
    const p = clamp01((-rect.top + (win.innerHeight || 1) * 0.15) / span);
    if (Math.abs(p - last) < 0.0005) return;
    last = p;
    setVars(hero, p, !usingScene);
  };

  const onScroll = () => {
    if (!frame) frame = win.requestAnimationFrame(update);
  };

  update();
  win.addEventListener('scroll', onScroll, { passive: true });
  win.addEventListener('resize', onScroll, { passive: true });

  return () => {
    if (frame) win.cancelAnimationFrame(frame);
    win.removeEventListener('scroll', onScroll);
    win.removeEventListener('resize', onScroll);
  };
}

const live = new Map();

export function initHero(root = (typeof document !== 'undefined' ? document : null)) {
  if (!root || !root.querySelectorAll) return () => {};
  const heroes = root.matches && root.matches('[data-v1-hero]')
    ? [root]
    : Array.from(root.querySelectorAll('[data-v1-hero]'));

  for (const hero of heroes) {
    if (live.has(hero)) continue; // safe to call again after router renders
    live.set(hero, setupHero(hero, root));
  }

  return destroy;
}

export function destroy() {
  for (const [hero, teardown] of live) {
    try { teardown(); } catch (err) { /* ignore */ }
    hero.classList.remove('is-js', 'is-static');
    live.delete(hero);
  }
}

if (win) {
  win.SpareSetuHeroV1 = { init: initHero, destroy };
  const boot = () => initHero(document);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
