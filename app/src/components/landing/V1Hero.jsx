import { useLayoutEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { prefersReducedMotion, useReveal } from "../../lib/scroll.js";
import "./V1Hero.css";

// Scroll-linked values, same ranges as the original v1-hero.js.
const ROT_RANGE = 220; // degrees of bearing spin across the hero
const RISE_RANGE = 70; // px the bearing lifts across the hero
const REST_PROGRESS = 0.35; // pose when motion is reduced
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function webglAvailable() {
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/**
 * Clay bearing in Three.js. Resolves to a handle, or null when WebGL is unavailable
 * (the CSS bearing stays visible as the static poster). three is loaded on demand.
 */
async function mountBearing(host, { reduce, onLost }) {
  if (!host || !webglAvailable()) return null;
  const THREE = await import("three");

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  } catch {
    return null;
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  camera.position.set(0, 0, 10);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);

  const canvas = renderer.domElement;
  canvas.className = "v1-hero__scene-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Clay-style 3D bearing that rotates as you scroll");
  host.appendChild(canvas);

  scene.add(new THREE.AmbientLight(0xffffff, 0.9));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(3, 4, 6);
  scene.add(key);
  const rim = new THREE.PointLight(0xa78bfa, 1.4, 20);
  rim.position.set(-4, -2, 3);
  scene.add(rim);

  const clay = new THREE.MeshStandardMaterial({ color: 0x6d28d9, roughness: 0.55, metalness: 0.05 });
  const light = new THREE.MeshStandardMaterial({ color: 0xddd3f5, roughness: 0.6 });
  const ball = new THREE.MeshStandardMaterial({ color: 0xa78bfa, roughness: 0.35 });

  const group = new THREE.Group();
  scene.add(group);
  const outer = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.42, 40, 120), clay);
  const race = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.16, 28, 96), light);
  const hub = new THREE.Mesh(new THREE.SphereGeometry(0.42, 40, 28), light);
  group.add(outer, race, hub);
  const ballGeo = new THREE.SphereGeometry(0.2, 28, 20);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const m = new THREE.Mesh(ballGeo, ball);
    m.position.set(Math.cos(a) * 1.3, Math.sin(a) * 1.3, 0);
    group.add(m);
  }

  let progress = REST_PROGRESS;
  let elapsed = 0;
  let raf = 0;
  let running = false;
  let visible = true;
  let last = 0;

  const pose = () => {
    group.rotation.x = -0.35;
    group.rotation.y = Math.sin(elapsed * 0.3) * 0.05;
    group.rotation.z = THREE.MathUtils.degToRad(-12 + progress * ROT_RANGE);
    group.position.y = -progress * 0.5;
  };
  const render = () => {
    pose();
    renderer.render(scene, camera);
  };

  const resize = () => {
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  };
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
  ro?.observe(host);

  const frame = (now) => {
    raf = 0;
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    elapsed += dt;
    render();
    raf = requestAnimationFrame(frame);
  };
  const updateLoop = () => {
    const shouldRun = visible && !reduce;
    if (shouldRun && !running) {
      running = true;
      last = 0;
      raf = requestAnimationFrame(frame);
    } else if (!shouldRun && running) {
      running = false;
      cancelAnimationFrame(raf);
      raf = 0;
    }
    if (!running) render();
  };
  const io = typeof IntersectionObserver !== "undefined"
    ? new IntersectionObserver((entries) => {
        visible = entries[entries.length - 1].isIntersecting;
        updateLoop();
      })
    : null;
  io?.observe(host);

  const onContextLost = (e) => {
    e.preventDefault();
    running = false;
    cancelAnimationFrame(raf);
    onLost?.();
  };
  canvas.addEventListener("webglcontextlost", onContextLost);

  resize();
  updateLoop();

  return {
    setProgress(p) {
      progress = clamp01(p);
      if (!running) render();
    },
    dispose() {
      running = false;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      canvas.removeEventListener("webglcontextlost", onContextLost);
      scene.traverse((obj) => obj.geometry?.dispose());
      [clay, light, ball].forEach((m) => m.dispose());
      renderer.dispose();
      renderer.forceContextLoss?.();
      canvas.remove();
    },
  };
}

export default function V1Hero() {
  const heroRef = useRef(null);
  const bearingRef = useRef(null);
  const sceneRef = useRef(null);

  useReveal(heroRef);

  useLayoutEffect(() => {
    const hero = heroRef.current;
    const poster = bearingRef.current;
    const host = sceneRef.current;
    if (!hero) return undefined;
    const reduce = prefersReducedMotion();

    const setVars = (p) => {
      hero.style.setProperty("--v1-p", p.toFixed(4));
      hero.style.setProperty("--v1-rot", (-12 + p * ROT_RANGE).toFixed(2) + "deg");
      hero.style.setProperty("--v1-rise", (-p * RISE_RANGE).toFixed(2) + "px");
    };

    let st = null;
    let handle = null;
    let cancelled = false;
    let progress = REST_PROGRESS;

    if (reduce) {
      hero.classList.add("is-static");
      setVars(REST_PROGRESS);
    } else {
      st = ScrollTrigger.create({
        trigger: hero,
        start: "top bottom",
        end: "bottom top",
        onUpdate(self) {
          progress = self.progress;
          setVars(progress);
          handle?.setProgress(progress);
        },
      });
      progress = st.progress || 0;
      setVars(progress);
    }

    const showPoster = () => {
      if (poster) poster.hidden = false;
    };
    mountBearing(host, {
      reduce,
      onLost: () => {
        handle?.dispose();
        handle = null;
        showPoster();
      },
    })
      .then((h) => {
        if (cancelled) {
          h?.dispose();
          return;
        }
        if (!h) return; // no WebGL: the CSS bearing is the poster
        handle = h;
        h.setProgress(reduce ? REST_PROGRESS : progress);
        if (poster) poster.hidden = true;
      })
      .catch(() => showPoster());

    return () => {
      cancelled = true;
      st?.kill();
      handle?.dispose();
      handle = null;
      hero.classList.remove("is-static");
      showPoster();
    };
  }, []);

  // The scroll cue scrolls to the next section rather than to a missing anchor.
  const scrollNext = (e) => {
    e.preventDefault();
    const next = heroRef.current?.nextElementSibling;
    next?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "start",
    });
  };

  return (
    <section ref={heroRef} className="v1-hero" id="v1-hero" data-v1-hero aria-labelledby="v1-hero-title">
        <div className="v1-hero__bg" aria-hidden="true">
          <div className="v1-hero__glow v1-hero__glow--a"></div>
          <div className="v1-hero__glow v1-hero__glow--b"></div>
          <div className="v1-hero__grid"></div>
        </div>
        <div className="v1-hero__inner">
          <div className="v1-hero__copy">
            <p className="v1-hero__eyebrow" data-reveal="up">
              <span className="v1-hero__pulse" aria-hidden="true"></span>
              Spare parts, live across the district
            </p>
            <h1 id="v1-hero-title" className="v1-hero__title" data-reveal="up" data-delay="80">
              Spare parts reach a stopped factory line in <span className="v1-hero__accent">minutes</span>, not days.
            </h1>
            <p className="v1-hero__lede" data-reveal="up" data-delay="160">
              SpareSetu matches a breakdown to the nearest supplier with the part in stock,
              so the line restarts before the shift ends.
            </p>
            <div className="v1-hero__ctas" data-reveal="up" data-delay="240">
              <Link className="v1-hero__btn v1-hero__btn--primary" to="/ops" data-route="ops">
                Raise a request
              </Link>
              <Link className="v1-hero__btn v1-hero__btn--ghost" to="/supplier" data-route="supplier">
                List your stock
              </Link>
            </div>
            <ul className="v1-hero__stats" data-reveal="up" data-delay="320" aria-label="Key figures">
              <li><strong>minutes</strong><span>to find a matching part</span></li>
              <li><strong>1 tap</strong><span>to raise a request</span></li>
              <li><strong>0</strong><span>paper forms needed</span></li>
            </ul>
          </div>
          <div className="v1-hero__visual" data-reveal="scale" data-delay="120">
            <div className="v1-hero__stage">
              <div className="v1-hero__ring" aria-hidden="true"></div>
              <div ref={sceneRef} className="v1-hero__scene"></div>
              <div ref={bearingRef} className="v1-hero__bearing" role="img" aria-label="Clay-style 3D bearing that rotates as you scroll">
                <div className="v1-hero__bearing-outer"></div>
                <div className="v1-hero__bearing-race"></div>
                <div className="v1-hero__bearing-ball b1"></div>
                <div className="v1-hero__bearing-ball b2"></div>
                <div className="v1-hero__bearing-ball b3"></div>
                <div className="v1-hero__bearing-ball b4"></div>
                <div className="v1-hero__bearing-ball b5"></div>
                <div className="v1-hero__bearing-ball b6"></div>
                <div className="v1-hero__bearing-ball b7"></div>
                <div className="v1-hero__bearing-ball b8"></div>
                <div className="v1-hero__bearing-hub"></div>
              </div>
              <div className="v1-hero__tag v1-hero__tag--a">Bearing 6205 · In stock 14</div>
              <div className="v1-hero__tag v1-hero__tag--b">Nearest supplier · 4.2 km</div>
            </div>
          </div>
        </div>
        <a className="v1-hero__scroll" href="#v1-hero-next" aria-label="Scroll to next section" onClick={scrollNext}>
          <span></span>
        </a>

    </section>
  );
}
