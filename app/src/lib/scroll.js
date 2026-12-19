// Scroll motion for the landing sections: GSAP ScrollTrigger reveals, parallax and
// the pinned story. Every tween and trigger is created inside gsap.context and is
// reverted on unmount, so nothing leaks between route changes.
//
// Hooks:
//   useReveal(scopeRef)
//     [data-reveal="up|left|right|scale"] [data-delay="ms"]  fade and slide in once
//     [data-reveal-stagger]                                  children reveal in sequence
//     [data-parallax="0.2"]                                  scroll-linked vertical drift
//   useScrollStory(scopeRef, { onProgress, onStep })
//     [data-pin-story][data-pin-steps="4"] .pin-step         pinned story. Sets
//     data-pin-ready, data-step, --pin-progress, is-active / is-past on steps, and
//     calls onProgress(p, { pinned }) and onStep(index) as the reader scrolls.
//
// Reduced motion: no transforms, no pinning, no counting. Content shows in its final state.

import { useLayoutEffect, useRef } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import "../styles/scroll.css";

gsap.registerPlugin(ScrollTrigger);

export function prefersReducedMotion() {
  return typeof window !== "undefined" &&
    !!window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Indian digit grouping: 1234567 -> 12,34,567. */
export function formatIndian(value, decimals = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  const fixed = decimals > 0 ? Math.abs(n).toFixed(decimals) : String(Math.round(Math.abs(n)));
  const [intPart, frac] = fixed.split(".");
  const grouped = intPart.length <= 3
    ? intPart
    : intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + intPart.slice(-3);
  const sign = n < 0 && Number(fixed) !== 0 ? "-" : "";
  return sign + grouped + (frac ? "." + frac : "");
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Keep the latest callbacks without re-running the effect on every render.
function useLatest(value) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Reveals, parallax and stagger for every [data-reveal] inside scopeRef.
 * Hidden state is set by GSAP when it runs, so there is no flash and no
 * hidden content when JS or motion is off.
 */
export function useReveal(scopeRef) {
  useLayoutEffect(() => {
    const root = scopeRef.current;
    if (!root) return undefined;
    const reduce = prefersReducedMotion();

    const ctx = gsap.context(() => {
      if (reduce) return;

      // Children of a stagger parent reveal in order unless they set their own data-reveal.
      root.querySelectorAll("[data-reveal-stagger]").forEach((parent) => {
        Array.from(parent.children).forEach((kid, i) => {
          if (!kid.hasAttribute("data-reveal")) {
            kid.setAttribute("data-reveal", "up");
            kid.style.setProperty("--reveal-index", String(i));
          }
        });
      });

      root.querySelectorAll("[data-reveal]").forEach((el) => {
        const kind = el.getAttribute("data-reveal");
        const delay = parseInt(el.getAttribute("data-delay") || "", 10);
        const index = parseInt(el.style.getPropertyValue("--reveal-index") || "", 10);
        const from = { opacity: 0 };
        if (kind === "left") from.x = -32;
        else if (kind === "right") from.x = 32;
        else if (kind === "scale") from.scale = 0.94;
        else from.y = 28;
        const stagger = Number.isFinite(index) && !el.hasAttribute("data-delay")
          ? Math.min(index, 10) * 0.08
          : 0;
        gsap.from(el, {
          ...from,
          duration: 0.9,
          ease: "power3.out",
          delay: (Number.isFinite(delay) ? delay / 1000 : 0) + stagger,
          clearProps: "transform,opacity,scale",
          scrollTrigger: { trigger: el, start: "top 88%", once: true },
        });
      });

      root.querySelectorAll("[data-parallax]").forEach((el) => {
        const factor = clamp(parseFloat(el.getAttribute("data-parallax")) || 0.2, -1, 1);
        const travel = 120 * factor;
        gsap.fromTo(
          el,
          { y: -travel },
          {
            y: travel,
            ease: "none",
            scrollTrigger: {
              trigger: el.parentElement || el,
              start: "top bottom",
              end: "bottom top",
              scrub: true,
            },
          },
        );
      });
    }, root);

    return () => ctx.revert();
  }, [scopeRef]);
}

/**
 * Pinned scroll story. Works only when motion is allowed; otherwise the section
 * stays in its stacked, fully visible layout and onProgress is called once with pinned=false.
 */
export function useScrollStory(scopeRef, { onProgress, onStep } = {}) {
  const latest = useLatest({ onProgress, onStep });

  useLayoutEffect(() => {
    const section = scopeRef.current;
    if (!section) return undefined;

    const steps = Math.max(1, parseInt(section.getAttribute("data-pin-steps"), 10) || 3);
    const stepEls = Array.from(section.querySelectorAll(".pin-step"));
    const reduce = prefersReducedMotion();
    section.classList.add("pin-story");
    section.style.setProperty("--pin-steps", String(steps));

    let lastStep = -1;
    const applyStep = (progress) => {
      const step = Math.min(steps - 1, Math.floor(progress * steps));
      section.style.setProperty("--pin-progress", progress.toFixed(4));
      section.setAttribute("data-step", String(step));
      if (step !== lastStep) {
        lastStep = step;
        stepEls.forEach((el, i) => {
          el.classList.toggle("is-active", i === step);
          el.classList.toggle("is-past", i < step);
        });
        latest.current.onStep?.(step);
      }
    };

    if (reduce) {
      latest.current.onProgress?.(1, { pinned: false });
      return () => {};
    }

    section.setAttribute("data-pin-ready", "");
    const ctx = gsap.context(() => {
      ScrollTrigger.create({
        trigger: section,
        start: "top top",
        end: "bottom bottom",
        scrub: 0.8,
        onUpdate(self) {
          applyStep(self.progress);
          latest.current.onProgress?.(self.progress, { pinned: true });
        },
      });
    }, section);

    // Initial paint at the current scroll position.
    const initial = (() => {
      const vh = window.innerHeight || document.documentElement.clientHeight || 1;
      const rect = section.getBoundingClientRect();
      return clamp(-rect.top / Math.max(1, rect.height - vh), 0, 1);
    })();
    applyStep(initial);
    latest.current.onProgress?.(initial, { pinned: true });

    return () => {
      ctx.revert();
      section.removeAttribute("data-pin-ready");
      section.removeAttribute("data-step");
      section.style.removeProperty("--pin-progress");
      stepEls.forEach((el) => el.classList.remove("is-active", "is-past"));
    };
  }, [scopeRef, latest]);
}
