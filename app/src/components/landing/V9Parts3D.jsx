import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import './V9Parts3D.css';
import { mountPartsScene } from '../../three/scene3d.js';
import { PART_NAMES, PART_LABELS } from '../../three/parts3d.js';

// SpareSetu v9: pinned, scroll-scrubbed 360-degree view of one clay spare part at a time.
// Ported from web/sections/v9-parts3d.js. Synthetic demo data, not catalogue specs.
// - Scroll across the pinned track turns the part 0..360 degrees (a pivot spins the holder).
// - Picking a part (list, keyboard, or the reduced-motion select) disposes the old scene and
//   mounts the new one, so one WebGL context exists at a time.
// - Reduced motion: no pin, no scroll turn, a still view of the part chosen from a select menu.
// - No WebGL: a poster stays in place of the canvas.

const STATIC_PROGRESS = 0.12; // about 43 degrees: shows the part in three-quarter view
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

const PART_SPECS = {
  bearing: { code: 'BRG-6204', bore: '20 mm', width: '14 mm', use: 'Motor shafts, conveyor idlers, fans' },
  belt: { code: 'VBT-A42', bore: '24 mm pulley bore', width: '13 mm belt top width', use: 'Fan and compressor drives' },
  sensor: { code: 'PRX-M12-N', bore: '12 mm sensing face', width: '12 mm body (M12)', use: 'Detecting metal parts on lines' },
  valve: { code: 'SOL-5/2-14', bore: '6 mm orifice', width: '30 mm body', use: 'Pneumatic cylinder control, packaging lines' },
  motor: { code: 'MTR-1.5K', bore: '28 mm shaft', width: '160 mm frame length', use: 'Pumps, fans, conveyor drives' },
  gearbox: { code: 'GBX-P2-40', bore: '25 mm output bore', width: '85 mm housing', use: 'Mixers, conveyor and winch drives' },
  oring: { code: 'ORG-35x2.6', bore: '35 mm inner diameter', width: '2.62 mm cross-section', use: 'Hydraulic flange and port seals' },
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

const reducedNow = () =>
  typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(REDUCED_QUERY).matches;

// Scroll progress across the pinned track: 0 at its top edge, 1 at its bottom edge.
function trackProgress(track) {
  const range = track.offsetHeight - window.innerHeight;
  if (range <= 0) return 0;
  return clamp01(-track.getBoundingClientRect().top / range);
}

export default function V9Parts3D() {
  const trackRef = useRef(null);
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const pivotRef = useRef(null);
  const progressRef = useRef(0);
  const itemRefs = useRef({});
  const [reduced, setReduced] = useState(reducedNow);
  const [active, setActive] = useState(PART_NAMES[0]);
  const [turn, setTurn] = useState(0); // degrees, 0..360
  const [fallback, setFallback] = useState(false);
  const mode = reduced ? 'static' : 'pinned';

  // Apply a progress value to the pivot, the stage and the readout.
  const applyProgress = useCallback((p) => {
    const v = clamp01(p);
    progressRef.current = v;
    if (pivotRef.current) pivotRef.current.rotation.y = v * Math.PI * 2;
    if (stageRef.current) stageRef.current.setProgress(v);
    setTurn(Math.round(v * 360));
  }, []);

  // Reduced motion changes live.
  useEffect(() => {
    const mq = window.matchMedia(REDUCED_QUERY);
    const onChange = (e) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Pinned mode: scroll position turns the part. Declared before the stage effect so the
  // first mount starts at the current scroll position.
  useEffect(() => {
    if (mode !== 'pinned') return undefined;
    const track = trackRef.current;
    if (!track) return undefined;
    let frame = 0;
    const sync = () => {
      frame = 0;
      applyProgress(trackProgress(track));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    sync();
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [mode, applyProgress]);

  // One stage per active part: dispose the old scene before mounting the new one.
  useEffect(() => {
    const container = canvasRef.current;
    if (!container) return undefined;
    const isStatic = mode === 'static';
    const name = active;
    let stage = null;
    try {
      stage = mountPartsScene(container, {
        parts: [name],
        scroll: isStatic ? STATIC_PROGRESS : progressRef.current,
        bindScroll: false,
        introOnEnter: !isStatic,
        label: `3D clay model of ${PART_LABELS[name]}${isStatic ? ', static view' : ', turns with scroll'}`,
        onContextLost: () => setFallback(true),
      });
    } catch (err) {
      stage = null;
    }
    setFallback(!stage || !stage.available);
    stageRef.current = stage;

    // Pivot between the rig and the holder, so the part can spin 360 degrees about Y.
    if (stage && stage.available && stage.scene) {
      const holder = stage.scene.getObjectByName(`holder-${name}`);
      if (holder && holder.parent) {
        const pivot = new THREE.Group();
        pivot.name = 'v9-spin';
        holder.parent.add(pivot);
        pivot.add(holder);
        pivotRef.current = pivot;
      }
    }
    applyProgress(isStatic ? STATIC_PROGRESS : progressRef.current);

    return () => {
      if (stage) {
        try { stage.dispose(); } catch (err) { /* keep the page alive */ }
      }
      if (stageRef.current === stage) stageRef.current = null;
      pivotRef.current = null;
    };
  }, [active, mode, applyProgress]);

  const scrollToProgress = (p) => {
    const track = trackRef.current;
    if (!track) return;
    const range = track.offsetHeight - window.innerHeight;
    const top = track.getBoundingClientRect().top + window.pageYOffset + p * range;
    window.scrollTo({ top, behavior: reducedNow() ? 'auto' : 'smooth' });
  };

  // choose(name): makes a part active. A jump resets the turn and scrolls the track to its start.
  const choose = (name, { jump = false, focus = false } = {}) => {
    if (!PART_NAMES.includes(name)) return;
    setActive(name);
    if (focus && itemRefs.current[name]) itemRefs.current[name].focus();
    if (jump && mode === 'pinned') {
      applyProgress(0);
      const track = trackRef.current;
      if (track && (window.pageYOffset > 0 || trackProgress(track) > 0)) scrollToProgress(0);
    }
  };

  const onListKey = (e) => {
    const idx = PART_NAMES.indexOf(active);
    const n = PART_NAMES.length;
    const targets = { ArrowDown: idx + 1, ArrowRight: idx + 1, ArrowUp: idx - 1, ArrowLeft: idx - 1, Home: 0, End: n - 1 };
    if (!(e.key in targets)) return;
    e.preventDefault();
    const next = PART_NAMES[((targets[e.key] % n) + n) % n];
    choose(next, { jump: true, focus: true });
  };

  // Turn slider scrubs the page in pinned mode and sets the view directly in static mode.
  const onTurn = (e) => {
    const p = clamp01(Number(e.target.value) / 360);
    if (mode === 'pinned') scrollToProgress(p);
    else applyProgress(p);
  };

  const spec = PART_SPECS[active];
  const partIndex = PART_NAMES.indexOf(active) + 1;
  const label = `3D clay model of ${PART_LABELS[active]}`;

  return (
    <section
      className={`v9-parts3d${reduced ? ' v9-parts3d--static' : ''}`}
      id="v9-parts3d"
      aria-labelledby="v9-parts3d-title"
    >
      <header className="v9-parts3d__head">
        <p className="v9-parts3d__eyebrow">Spare parts, shown physically</p>
        <h2 className="v9-parts3d__title" id="v9-parts3d-title">Turn each part in your hand</h2>
        <p className="v9-parts3d__lede">Scroll to turn one part through a full 360°. Pick a part from the list to jump to it. Each card lists its bore, width and typical use.</p>
      </header>

      <div ref={trackRef} className="v9-parts3d__track">
        <div className="v9-parts3d__sticky">
          <nav className="v9-parts3d__list" aria-label="Spare parts" hidden={reduced} onKeyDown={onListKey}>
            <ul>
              {PART_NAMES.map((name, i) => (
                <li key={name}>
                  <button
                    ref={(el) => { itemRefs.current[name] = el; }}
                    type="button"
                    className="v9-parts3d__item"
                    aria-current={name === active ? 'true' : 'false'}
                    tabIndex={name === active ? 0 : -1}
                    onClick={() => choose(name, { jump: true, focus: false })}
                  >
                    <span className="v9-parts3d__num">{i + 1}</span>
                    <span className="v9-parts3d__item-text">
                      <span className="v9-parts3d__item-name">{PART_LABELS[name]}</span>
                      <span className="v9-parts3d__item-code">{PART_SPECS[name].code}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>

          <div className="v9-parts3d__stage">
            <div className="v9-parts3d__view">
              <div ref={canvasRef} className="v9-parts3d__canvas" />
              {fallback && (
                <div className="scene-fallback v9-parts3d__poster" role="img" aria-label={label}>
                  <span className="scene-fallback__label">{label}</span>
                </div>
              )}
            </div>
            <div className="v9-parts3d__hud" hidden={reduced}>
              <label className="v9-parts3d__hint" htmlFor="v9-parts3d-turn">Turn</label>
              <input
                className="v9-parts3d__turn"
                id="v9-parts3d-turn"
                type="range"
                min="0"
                max="360"
                step="1"
                value={turn}
                onChange={onTurn}
                aria-label="Part rotation in degrees"
              />
              <output className="v9-parts3d__angle" htmlFor="v9-parts3d-turn">{`${turn % 360}\u00b0`}</output>
            </div>
          </div>

          <aside className="v9-parts3d__card" aria-live="polite">
            <p className="v9-parts3d__kicker">{`Part ${partIndex} of ${PART_NAMES.length} / ${spec.code}`}</p>
            <h3 className="v9-parts3d__card-title">{PART_LABELS[active]}</h3>
            <dl className="v9-parts3d__spec">
              <div><dt>Bore</dt><dd>{spec.bore}</dd></div>
              <div><dt>Width</dt><dd>{spec.width}</dd></div>
              <div><dt>Typical use</dt><dd>{spec.use}</dd></div>
            </dl>
            <p className="v9-parts3d__note">Synthetic demo values for layout testing. Not a catalogue spec.</p>
          </aside>
        </div>
      </div>

      <div className="v9-parts3d__select-wrap" hidden={!reduced}>
        <label className="v9-parts3d__select-label" htmlFor="v9-parts3d-select">Choose a part</label>
        <select
          className="v9-parts3d__select"
          id="v9-parts3d-select"
          value={active}
          onChange={(e) => choose(e.target.value, { jump: false, focus: false })}
        >
          {PART_NAMES.map((name) => (
            <option key={name} value={name}>{PART_LABELS[name]}</option>
          ))}
        </select>
      </div>
    </section>
  );
}
