// scene3d.js: shared Three.js stage (renderer, loop, visibility, resize, intro, dispose) and the parts scene.
// Pattern (same as the Sarkari Saathi reference): the picture is a pure function of progress p in [0,1]
// (setProgress(p)) plus a small time-based idle layer. Intro runs once when the scene enters the viewport.
import * as THREE from '../vendor/three/three.module.min.js';
import { addStudioLights, buildPart, PART_NAMES, PART_LABELS } from './parts3d.js';

const reduceQuery = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

export function prefersReducedMotion() {
  return !!(reduceQuery && reduceQuery.matches);
}

export const clamp01 = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
};
export const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
export const smoothstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// Arc-length parameterised track through keyed points: sample(p) gives evenly spaced motion.
// keys: array of [p, x, y, z]. Returns { sample(p, out) }.
export function buildKeyedTrack(keys) {
  const pts = keys.map((k) => new THREE.Vector3(k[1], k[2], k[3]));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const N = 400;
  const cum = [0];
  let prev = curve.getPoint(0);
  for (let i = 1; i <= N; i++) {
    const q = curve.getPoint(i / N);
    cum.push(cum[i - 1] + q.distanceTo(prev));
    prev = q;
  }
  const total = cum[N] || 1;
  const uKeys = keys.map((_, k) => cum[Math.round((k / (keys.length - 1)) * N)] / total);
  const pKeys = keys.map((k) => k[0]);
  return {
    sample(p, out) {
      const v = clamp01(p);
      let u;
      if (v <= pKeys[0]) u = uKeys[0];
      else if (v >= pKeys[pKeys.length - 1]) u = uKeys[uKeys.length - 1];
      else {
        let i = 0;
        while (v > pKeys[i + 1]) i++;
        const f = (v - pKeys[i]) / (pKeys[i + 1] - pKeys[i]);
        u = uKeys[i] + (uKeys[i + 1] - uKeys[i]) * f;
      }
      return curve.getPointAt(u, out);
    },
  };
}

// Frees geometries and materials under a root object (shared geometries may be disposed twice: safe).
export function disposeTree(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    mats.forEach((m) => m.dispose());
  });
}

function showFallback(container, label) {
  container.classList.add('scene3d--fallback');
  if (container.querySelector('.scene-fallback')) return;
  const poster = document.createElement('div');
  poster.className = 'scene-fallback';
  poster.setAttribute('role', 'img');
  poster.setAttribute('aria-label', label);
  const text = document.createElement('span');
  text.className = 'scene-fallback__label';
  text.textContent = label;
  poster.appendChild(text);
  container.appendChild(poster);
}

// Stub returned when WebGL is missing: the poster stays visible, every call is a no-op.
function inertStage(container, progress, label) {
  showFallback(container, label);
  let p = clamp01(progress);
  return {
    available: false,
    scene: null,
    camera: null,
    renderer: null,
    intro: 1,
    get progress() { return p; },
    setProgress(t) { p = clamp01(t); return p; },
    setIntro() {},
    render() {},
    dispose() { container.classList.remove('scene3d'); },
  };
}

// Probe once, without creating a renderer. three.js logs a console.error before it throws when
// WebGL is missing, so checking first keeps the no-WebGL poster path free of console errors.
let webglProbe = null;
function webglAvailable() {
  if (webglProbe !== null) return webglProbe;
  try {
    const c = document.createElement('canvas');
    webglProbe = !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch (err) {
    webglProbe = false;
  }
  return webglProbe;
}

// createStage(container, opts) owns one WebGL renderer for one container.
// opts: { label, background, fov, cameraZ, scroll (0..1), bindScroll (bool), introOnEnter (bool),
//         introDuration (s), build(stage), onFrame(dt, elapsed, progress, stage),
//         onResize(aspect, camera, stage), onDispose(stage) }
export function createStage(container, opts = {}) {
  if (!container) throw new Error('createStage: container is required');
  const label = opts.label || '3D view';
  let progress = clamp01(opts.scroll);

  let renderer;
  try {
    if (!webglAvailable()) throw new Error('WebGL is not available');
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
  } catch (err) {
    return inertStage(container, progress, label);
  }

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(opts.background !== undefined ? opts.background : 0xfaf8ff);
  const camera = new THREE.PerspectiveCamera(opts.fov || 35, 1, 0.1, 200);
  camera.position.set(0, 0, opts.cameraZ || 9);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const canvas = renderer.domElement;
  canvas.className = 'scene3d__canvas';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  container.classList.add('scene3d');
  container.appendChild(canvas);

  // intro: 0 -> 1 over introDuration seconds, started the first time the scene is on screen.
  const introDuration = opts.introDuration || 2.4;
  const reducedAtStart = prefersReducedMotion();
  let introAnim = !!opts.introOnEnter && !reducedAtStart;

  const stage = {
    available: true,
    scene,
    camera,
    renderer,
    elapsed: 0,
    intro: introAnim ? 0 : 1,
    get progress() { return progress; },
    get reduced() { return reduced; },
    setProgress,
    setIntro,
    render: renderOnce,
    dispose,
  };

  let raf = 0;
  let running = false;
  let visible = true;
  let disposed = false;
  let last = 0;
  let reduced = reducedAtStart;

  function size() {
    const w = Math.max(1, container.clientWidth || 1);
    const h = Math.max(1, container.clientHeight || Math.round(w * 0.6));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (opts.onResize) opts.onResize(camera.aspect, camera, stage);
  }

  function tick(dt) {
    if (introAnim) {
      stage.intro = Math.min(1, stage.intro + dt / introDuration);
      if (stage.intro >= 1) introAnim = false;
    }
    stage.elapsed += dt;
    if (opts.onFrame) opts.onFrame(dt, stage.elapsed, progress, stage);
  }

  // Reduced motion, or the loop is paused: one still frame at the current progress, no spin.
  function renderOnce() {
    if (disposed) return;
    if (opts.onFrame) opts.onFrame(0, stage.elapsed, progress, stage);
    renderer.render(scene, camera);
  }

  function frame(now) {
    raf = 0;
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    tick(dt);
    renderer.render(scene, camera);
    raf = requestAnimationFrame(frame);
  }

  // The loop runs only while the canvas is on screen and motion is allowed.
  function updateLoop() {
    if (disposed) return;
    const shouldRun = visible && !reduced;
    if (shouldRun && !running) {
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    } else if (!shouldRun && running) {
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
      renderOnce();
    }
  }

  function refresh() {
    if (!running) renderOnce();
  }

  function setProgress(t) {
    progress = clamp01(t);
    refresh();
    return progress;
  }

  function setIntro(t) {
    introAnim = false;
    stage.intro = clamp01(t);
    refresh();
    return stage.intro;
  }

  const onResize = () => { size(); refresh(); };
  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(onResize);
    ro.observe(container);
  } else {
    window.addEventListener('resize', onResize);
  }

  let io = null;
  if (typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      visible = entry.isIntersecting;
      updateLoop();
    }, { threshold: 0 });
    io.observe(container);
  }

  const onReduceChange = (e) => {
    reduced = e.matches;
    if (reduced) {
      introAnim = false;
      stage.intro = 1;
    }
    updateLoop();
    refresh();
  };
  if (reduceQuery && reduceQuery.addEventListener) reduceQuery.addEventListener('change', onReduceChange);

  const onScroll = () => {
    const r = container.getBoundingClientRect();
    const vh = window.innerHeight || 1;
    setProgress((vh - r.top) / (vh + r.height));
  };
  if (opts.bindScroll) window.addEventListener('scroll', onScroll, { passive: true });

  const onContextLost = (e) => {
    e.preventDefault();
    running = false;
    cancelAnimationFrame(raf);
    showFallback(container, label);
  };
  canvas.addEventListener('webglcontextlost', onContextLost);

  function dispose() {
    if (disposed) return;
    disposed = true;
    running = false;
    cancelAnimationFrame(raf);
    if (ro) ro.disconnect();
    else window.removeEventListener('resize', onResize);
    if (io) io.disconnect();
    if (reduceQuery && reduceQuery.removeEventListener) reduceQuery.removeEventListener('change', onReduceChange);
    if (opts.bindScroll) window.removeEventListener('scroll', onScroll);
    canvas.removeEventListener('webglcontextlost', onContextLost);
    if (opts.onDispose) opts.onDispose(stage);
    disposeTree(scene);
    renderer.dispose();
    if (renderer.forceContextLoss) renderer.forceContextLoss();
    canvas.remove();
    container.classList.remove('scene3d');
  }

  if (opts.build) opts.build(stage);
  size();
  renderOnce();
  updateLoop();
  return stage;
}

// mountPartsScene(container, opts): exploded-view row of spare parts on a camera arc.
// opts: { parts: string[] (default all), scroll: 0..1, bindScroll: bool, introOnEnter: bool (default true), label }
// setProgress(p) drives the exploded spacing, the part rotation and the camera arc.
export function mountPartsScene(container, opts = {}) {
  const names = (opts.parts && opts.parts.length ? opts.parts : PART_NAMES)
    .filter((n) => PART_NAMES.includes(n));
  if (!names.length) throw new Error('mountPartsScene: no known parts requested');
  const cols = Math.ceil(Math.sqrt(names.length));
  const rows = Math.ceil(names.length / cols);
  const MIN_SPACING = 2.0;
  const MAX_SPACING = 4.0;
  const label = opts.label || `Exploded view of ${names.map((n) => PART_LABELS[n]).join(', ')}`;

  let rig = null;
  let items = [];
  let autoAngle = 0;
  let orbitR = 12;
  const camKeys = [
    [0, -0.5, 1.5], [0.35, -0.1, 2.2], [0.7, 0.3, 2.6], [1, 0.55, 3.2],
  ];
  const camTrack = buildKeyedTrack(camKeys.map(([p, th, h]) => [p, th, h, 0]));
  const camOut = new THREE.Vector3();

  const stage = createStage(container, {
    label,
    fov: 35,
    cameraZ: 12,
    scroll: opts.scroll,
    bindScroll: opts.bindScroll,
    introOnEnter: opts.introOnEnter !== false,
    build(s) {
      addStudioLights(s.scene);
      rig = new THREE.Group();
      rig.name = 'rig';
      items = names.map((name, i) => {
        const holder = new THREE.Group();
        holder.name = `holder-${name}`;
        holder.add(buildPart(name));
        holder.userData.col = (i % cols) - (cols - 1) / 2;
        holder.userData.row = Math.floor(i / cols) - (rows - 1) / 2;
        rig.add(holder);
        return holder;
      });
      s.scene.add(rig);
    },
    onFrame(dt, elapsed, t, s) {
      autoAngle += dt * 0.25;
      applyLayout(t, s.intro, elapsed, s.camera);
    },
    onResize(aspect, camera) {
      // Fit the whole grid at the widest explode spacing; keep that distance for the arc.
      const halfX = ((cols - 1) / 2) * MAX_SPACING + 1.8;
      const halfY = ((rows - 1) / 2) * MAX_SPACING + 1.8;
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      orbitR = Math.max(4, Math.max(halfX / aspect, halfY) / tanHalf);
    },
  });

  function applyLayout(t, intro, elapsed, camera) {
    if (!rig) return;
    const eased = t * t * (3 - 2 * t); // smoothstep
    const spacing = THREE.MathUtils.lerp(MIN_SPACING, MAX_SPACING, eased);
    const introEase = easeOutCubic(intro);
    rig.rotation.y = t * Math.PI * 1.5 + autoAngle;
    items.forEach((h) => {
      const u = h.userData;
      h.position.set(u.col * spacing, -u.row * spacing * 0.8, 0);
      h.rotation.y = t * Math.PI * 0.5 * (u.col % 2 ? 1 : -1);
      h.scale.setScalar(0.25 + 0.75 * introEase);
    });
    // camera arc: angle and height keyed to progress, small idle sway from time
    camTrack.sample(t, camOut);
    const theta = camOut.x + Math.sin(elapsed * 0.3) * 0.03;
    camera.position.set(
      Math.sin(theta) * orbitR,
      camOut.y + Math.sin(elapsed * 0.5) * 0.05,
      Math.cos(theta) * orbitR
    );
    camera.lookAt(0, 0, 0);
  }

  return stage;
}
