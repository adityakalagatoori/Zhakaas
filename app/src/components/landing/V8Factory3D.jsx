import { useEffect, useRef, useState } from 'react';
import './V8Factory3D.css';
import { mountFactory } from '../../three/factory3d.js';

// SpareSetu v8: pinned scroll section that hosts the clay factory scene (src/three/factory3d.js).
// Ported from web/sections/v8-factory3d.js.
// - A 300vh track holds a sticky stage. Scroll progress (0..1 across the track) drives the camera
//   arc and which of the three captions are on (at 0.2, 0.5 and 0.8).
// - The scene mounts when the track enters the viewport and is disposed when it leaves, so only
//   one WebGL context is alive at a time and none survive unmount.
// - Reduced motion: no pin, no intro, every caption shown, a still frame at mid-section.
// - No WebGL: a poster stays in place of the canvas.

const LABEL = 'Clay-style 3D factory: a conveyor line, stacked stock crates and a delivery bay';
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';
const STILL_PROGRESS = 0.5;

const CAPTIONS = [
  {
    at: 0.2,
    step: '01 / 03',
    title: 'The line',
    body: 'Bearings, belts, sensors and seals come off the line as the conveyor runs.',
  },
  {
    at: 0.5,
    step: '02 / 03',
    title: 'The stock',
    body: 'Every part is counted and stacked against its machine before it moves.',
  },
  {
    at: 0.8,
    step: '03 / 03',
    title: 'The delivery',
    body: 'Crates leave the bay with the spare already matched to the plant waiting for it.',
  },
];

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export default function V8Factory3D() {
  const sectionRef = useRef(null);
  const trackRef = useRef(null);
  const mountRef = useRef(null);
  const stageRef = useRef(null);
  const progressRef = useRef(0);
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(REDUCED_QUERY).matches);
  const [fallback, setFallback] = useState(false);
  const [shown, setShown] = useState(0); // how many captions are on

  // Reduced motion changes live.
  useEffect(() => {
    const mq = window.matchMedia(REDUCED_QUERY);
    const onChange = (e) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Scroll progress across the pinned track. Drives the stage and the captions.
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;

    if (reduced) {
      progressRef.current = STILL_PROGRESS;
      if (stageRef.current) stageRef.current.setProgress(STILL_PROGRESS);
      setShown(CAPTIONS.length);
      return undefined;
    }

    let frame = 0;
    const compute = () => {
      frame = 0;
      const rect = track.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight || 1;
      const range = Math.max(1, rect.height - vh);
      const p = clamp01(-rect.top / range);
      progressRef.current = p;
      if (stageRef.current) stageRef.current.setProgress(p);
      setShown(CAPTIONS.filter((c) => p >= c.at).length);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(compute);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    compute();
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [reduced]);

  // Mount the 3D stage only while the track is on screen.
  useEffect(() => {
    const track = trackRef.current;
    const container = mountRef.current;
    if (!track || !container) return undefined;
    let stage = null;

    const mount = () => {
      if (stage) return;
      try {
        stage = mountFactory(container, {
          scroll: progressRef.current,
          bindScroll: false,
          introOnEnter: true,
          label: LABEL,
          onContextLost: () => setFallback(true),
        });
      } catch (err) {
        stage = null;
        setFallback(true);
        return;
      }
      if (!stage.available) setFallback(true);
      stageRef.current = stage;
      stage.setProgress(progressRef.current);
    };

    const unmount = () => {
      if (!stage) return;
      const current = stage;
      stage = null;
      if (stageRef.current === current) stageRef.current = null;
      try { current.dispose(); } catch (err) { /* a failed dispose must not break the page */ }
    };

    if (typeof IntersectionObserver === 'function') {
      const io = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (entry.isIntersecting) mount();
        else unmount();
      }, { threshold: 0 });
      io.observe(track);
      return () => {
        io.disconnect();
        unmount();
      };
    }

    mount();
    return () => unmount();
  }, []);

  const pinned = !reduced;

  return (
    <section
      ref={sectionRef}
      className="v8-factory3d"
      aria-labelledby="v8-factory3d-title"
      data-pin-ready={pinned ? '' : undefined}
    >
      <header className="v8-factory3d__head">
        <p className="v8-factory3d__eyebrow">From the floor to the field</p>
        <h2 className="v8-factory3d__title" id="v8-factory3d-title">Follow one spare from the line to your machine</h2>
        <p className="v8-factory3d__lede">Scroll to walk the factory: the line makes the part, the stock holds it, and the delivery gets it to the plant that needs it.</p>
      </header>

      <div ref={trackRef} className="v8-factory3d__track">
        <div className="pin-stage">
          <div className="v8-factory3d__stage" role="img" aria-label={LABEL}>
            <div ref={mountRef} className="v8-factory3d__mount" />
            {fallback && (
              <div className="scene-fallback" role="img" aria-label={LABEL}>
                <span className="scene-fallback__label">{LABEL}</span>
              </div>
            )}
          </div>

          <ol className="v8-factory3d__captions" aria-label="Story steps">
            {CAPTIONS.map((c, i) => (
              <li
                key={c.step}
                className={`v8-factory3d__caption${i < shown ? ' is-on' : ''}`}
                data-at={c.at}
              >
                <span className="v8-factory3d__caption-step">{c.step}</span>
                <span className="v8-factory3d__caption-title">{c.title}</span>
                <span className="v8-factory3d__caption-body">{c.body}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
