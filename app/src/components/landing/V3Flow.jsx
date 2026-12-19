import { useLayoutEffect, useRef } from "react";
import "./V3Flow.css";

// Segment windows on the 0..1 progress scale (from the original v3-flow.js).
const LINES = [
  { key: "supplier-factory", from: 0.0, to: 0.3, a: "supplier", b: "factory" },
  { key: "factory-dealer", from: 0.3, to: 0.6, a: "factory", b: "dealer" },
  { key: "factory-repair", from: 0.35, to: 0.65, a: "factory", b: "repair" },
];

// Node reveal windows: each node fades and rises over [at, at + 0.12].
const NODES = [
  { key: "supplier", at: 0.0 },
  { key: "factory", at: 0.24 },
  { key: "dealer", at: 0.62 },
  { key: "repair", at: 0.66 },
];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const window01 = (p, from, to) => {
  if (to <= from) return p >= to ? 1 : 0;
  return clamp((p - from) / (to - from), 0, 1);
};

// Cubic path between two node cards, measured in the diagram's pixel space.
function anchorPoints(aEl, bEl, box) {
  const ar = aEl.getBoundingClientRect();
  const br = bEl.getBoundingClientRect();
  const ax = ar.left - box.left, ay = ar.top - box.top;
  const bx = br.left - box.left, by = br.top - box.top;
  const acx = ax + ar.width / 2, acy = ay + ar.height / 2;
  const bcx = bx + br.width / 2, bcy = by + br.height / 2;
  const dx = bcx - acx, dy = bcy - acy;
  let p1, p2, c1, c2;

  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) {
      p1 = { x: ax + ar.width, y: acy };
      p2 = { x: bx, y: bcy };
    } else {
      p1 = { x: ax, y: acy };
      p2 = { x: bx + br.width, y: bcy };
    }
    const mx = (p1.x + p2.x) / 2;
    c1 = { x: mx, y: p1.y };
    c2 = { x: mx, y: p2.y };
  } else {
    if (dy >= 0) {
      p1 = { x: acx, y: ay + ar.height };
      p2 = { x: bcx, y: by };
    } else {
      p1 = { x: acx, y: ay };
      p2 = { x: bcx, y: by + br.height };
    }
    const my = (p1.y + p2.y) / 2;
    c1 = { x: p1.x, y: my };
    c2 = { x: p2.x, y: my };
  }
  return { p1, c1, c2, p2 };
}

const pathD = (pts) =>
  "M" + pts.p1.x.toFixed(1) + " " + pts.p1.y.toFixed(1) +
  " C" + pts.c1.x.toFixed(1) + " " + pts.c1.y.toFixed(1) + " " +
  pts.c2.x.toFixed(1) + " " + pts.c2.y.toFixed(1) + " " +
  pts.p2.x.toFixed(1) + " " + pts.p2.y.toFixed(1);

/**
 * Scroll-linked supply diagram. Lines draw and nodes fade in as the section moves
 * through the viewport. Reduced motion shows the completed diagram with no listeners.
 * Returns a cleanup that removes every listener and observer.
 */
function initFlow(root) {
  const diagram = root.querySelector("[data-flow-diagram]");
  const svg = root.querySelector("[data-flow-svg]");
  if (!diagram || !svg) return () => {};

  const reduceQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  const nodeEls = {};
  NODES.forEach((n) => {
    nodeEls[n.key] = diagram.querySelector(`[data-flow-node="${n.key}"]`);
  });
  const lineEls = {};
  const trackEls = {};
  const dotEls = {};
  LINES.forEach((l) => {
    lineEls[l.key] = svg.querySelector(`[data-flow-line="${l.key}"]`);
    trackEls[l.key] = svg.querySelector(`[data-flow-track="${l.key}"]`);
    dotEls[l.key] = svg.querySelector(`[data-flow-dot="${l.key}"]`);
  });

  let lastP = -1;
  let raf = 0;
  const lengths = {};
  let attached = false;

  function layout() {
    const box = diagram.getBoundingClientRect();
    const w = Math.max(1, box.width);
    const h = Math.max(1, box.height);
    svg.setAttribute("viewBox", `0 0 ${w.toFixed(0)} ${h.toFixed(0)}`);
    LINES.forEach((l) => {
      const d = pathD(anchorPoints(nodeEls[l.a], nodeEls[l.b], box));
      lineEls[l.key].setAttribute("d", d);
      trackEls[l.key].setAttribute("d", d);
      lengths[l.key] = lineEls[l.key].getTotalLength ? lineEls[l.key].getTotalLength() : 0;
    });
    lastP = -1;
    schedule();
  }

  function paint(p) {
    root.style.setProperty("--p", p.toFixed(4));
    LINES.forEach((l) => {
      const seg = window01(p, l.from, l.to);
      const line = lineEls[l.key];
      line.style.setProperty("--seg", seg.toFixed(4));
      const dot = dotEls[l.key];
      const len = lengths[l.key] || 0;
      if (seg > 0 && seg < 1 && len > 0 && dot.getPointAtLength) {
        const pt = line.getPointAtLength(seg * len);
        dot.setAttribute("cx", pt.x.toFixed(1));
        dot.setAttribute("cy", pt.y.toFixed(1));
        dot.style.setProperty("--dot-o", "1");
      } else {
        dot.style.setProperty("--dot-o", "0");
      }
    });
    NODES.forEach((n) => {
      const el = nodeEls[n.key];
      if (el) el.style.setProperty("--n", window01(p, n.at, n.at + 0.12).toFixed(4));
    });
  }

  // Pinned (sticky stage) on large screens: progress runs while the stage is held.
  // Otherwise progress runs as the section travels through the viewport.
  function computeProgress() {
    const rect = root.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const H = rect.height;
    const stage = root.querySelector(".v3-flow__stage");
    const pinned = stage && window.getComputedStyle(stage).position === "sticky";
    if (pinned) {
      return clamp(-rect.top / Math.max(1, H - vh), 0, 1);
    }
    const start = vh * 0.85;
    const len = H * 0.7 + vh * 0.15;
    return clamp((start - rect.top) / Math.max(1, len), 0, 1);
  }

  function onFrame() {
    raf = 0;
    const p = computeProgress();
    if (Math.abs(p - lastP) > 0.0005) {
      lastP = p;
      paint(p);
    }
  }

  function schedule() {
    if (!attached || raf) return;
    raf = window.requestAnimationFrame(onFrame);
  }

  const onScroll = () => schedule();
  const onResize = () => layout();

  function attach() {
    if (attached) return;
    attached = true;
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
  }

  function detach() {
    if (!attached) return;
    attached = false;
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
  }

  function applyMotionPreference() {
    if (reduceQuery && reduceQuery.matches) {
      detach();
      root.classList.remove("is-js");
      root.classList.add("is-static");
      layout();
      paint(1);
      lastP = 1;
    } else {
      root.classList.remove("is-static");
      root.classList.add("is-js");
      layout();
      attach();
      schedule();
    }
  }

  applyMotionPreference();
  const onChange = () => applyMotionPreference();
  reduceQuery?.addEventListener?.("change", onChange);

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => layout()) : null;
  ro?.observe(diagram);

  // Font loading can move the cards after first paint.
  let alive = true;
  document.fonts?.ready?.then(() => alive && layout());

  return () => {
    alive = false;
    detach();
    reduceQuery?.removeEventListener?.("change", onChange);
    ro?.disconnect();
    if (raf) window.cancelAnimationFrame(raf);
    raf = 0;
    root.classList.remove("is-js", "is-static");
  };
}

export default function V3Flow() {
  const rootRef = useRef(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    return root ? initFlow(root) : undefined;
  }, []);

  return (
    <section ref={rootRef} className="v3-flow" id="v3-flow" aria-labelledby="v3-flow-title" data-v3-flow>
          <div className="v3-flow__stage">
            <header className="v3-flow__head">
              <p className="v3-flow__eyebrow">Supply flow</p>
              <h2 className="v3-flow__title" id="v3-flow-title">From supplier to the field, one spare at a time</h2>
              <p className="v3-flow__lede">Parts leave the supplier, are built at the factory, then reach dealers and repair shops. The lines draw as you scroll.</p>
            </header>
            <div className="v3-flow__meter" aria-hidden="true"><span className="v3-flow__meter-fill"></span></div>
            <div className="v3-flow__diagram" data-flow-diagram>
              <svg className="v3-flow__svg" aria-hidden="true" focusable="false" data-flow-svg>
                <defs>
                  <filter id="v3-flow-glow" x="-50%" y="-50%" width="200%" height="200%">
                    <feGaussianBlur stdDeviation="3" result="blur"/>
                    <feMerge>
                      <feMergeNode in="blur"/>
                      <feMergeNode in="SourceGraphic"/>
                    </feMerge>
                  </filter>
                </defs>
                <path className="v3-flow__track" data-flow-track="supplier-factory"></path>
                <path className="v3-flow__track" data-flow-track="factory-dealer"></path>
                <path className="v3-flow__track" data-flow-track="factory-repair"></path>
                <path className="v3-flow__line" pathLength="1" data-flow-line="supplier-factory"></path>
                <path className="v3-flow__line" pathLength="1" data-flow-line="factory-dealer"></path>
                <path className="v3-flow__line" pathLength="1" data-flow-line="factory-repair"></path>
                <circle className="v3-flow__dot" r="6" data-flow-dot="supplier-factory"></circle>
                <circle className="v3-flow__dot" r="6" data-flow-dot="factory-dealer"></circle>
                <circle className="v3-flow__dot" r="6" data-flow-dot="factory-repair"></circle>
              </svg>
              <article className="v3-flow__node v3-flow__node--supplier" data-flow-node="supplier">
                <div className="v3-flow__clay" aria-hidden="true">
                  <svg viewBox="0 0 48 48" className="v3-flow__icon" focusable="false">
                    <path d="M24 6 40 14v20l-16 8-16-8V14z"/>
                    <path d="M8 14l16 8 16-8M24 22v20"/>
                  </svg>
                </div>
                <div className="v3-flow__body">
                  <h3 className="v3-flow__name">Supplier</h3>
                  <p className="v3-flow__desc">Castings, seals and electronics</p>
                  <span className="v3-flow__chip">Lead time 6 days</span>
                </div>
              </article>
              <article className="v3-flow__node v3-flow__node--factory" data-flow-node="factory">
                <div className="v3-flow__clay" aria-hidden="true">
                  <svg viewBox="0 0 48 48" className="v3-flow__icon" focusable="false">
                    <path d="M6 42V22l12 8v-8l12 8V12h12v30z"/>
                    <path d="M6 42h36"/>
                    <path d="M12 36h4M22 36h4M32 36h4"/>
                  </svg>
                </div>
                <div className="v3-flow__body">
                  <h3 className="v3-flow__name">Factory</h3>
                  <p className="v3-flow__desc">Assembles and tests each spare</p>
                  <span className="v3-flow__chip">Batch 2,480 units</span>
                </div>
              </article>
              <article className="v3-flow__node v3-flow__node--dealer" data-flow-node="dealer">
                <div className="v3-flow__clay" aria-hidden="true">
                  <svg viewBox="0 0 48 48" className="v3-flow__icon" focusable="false">
                    <path d="M6 18 10 8h28l4 10z"/>
                    <path d="M9 18v22h30V18"/>
                    <path d="M20 40V28h8v12"/>
                  </svg>
                </div>
                <div className="v3-flow__body">
                  <h3 className="v3-flow__name">Dealer</h3>
                  <p className="v3-flow__desc">Holds regional stock</p>
                  <span className="v3-flow__chip">Stock 92%</span>
                </div>
              </article>
              <article className="v3-flow__node v3-flow__node--repair" data-flow-node="repair">
                <div className="v3-flow__clay" aria-hidden="true">
                  <svg viewBox="0 0 48 48" className="v3-flow__icon" focusable="false">
                    <path d="M31 6a9 9 0 0 0-8.4 12.2L8.6 33.2a4 4 0 0 0 5.6 5.6l15-14.1A9 9 0 0 0 42 17l-5 5-5-1-1-5 5-5a9 9 0 0 0-5-5z"/>
                  </svg>
                </div>
                <div className="v3-flow__body">
                  <h3 className="v3-flow__name">Repair shop</h3>
                  <p className="v3-flow__desc">Fits the part on the vehicle</p>
                  <span className="v3-flow__chip">Fitted today: 38</span>
                </div>
              </article>
            </div>
            <noscript>
              <p className="v3-flow__lede">Scripts are off, so the full diagram is shown.</p>
            </noscript>
          </div>


    </section>
  );
}
