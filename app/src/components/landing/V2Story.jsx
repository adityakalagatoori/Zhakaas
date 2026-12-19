import { useRef } from "react";
import { formatIndian, useScrollStory } from "../../lib/scroll.js";
import "./V2Story.css";

// Illustrative loss model from the original v2-story.js. The copy on the page says so.
const COST_PER_HOUR = 120000; // rupees per hour of stoppage
const STOP_HOURS = 3; // the counter runs up to 3 hours of loss
const FADE = 0.25; // crossfade width, in chapter units
const COUNTER_CHAPTER = 1; // chapter index that holds the live counter (0-based)
const CHAPTERS = 4;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Opacity of chapter i at story progress p (0..1). Each chapter owns 1/n of the track.
function chapterOpacity(i, n, p) {
  const local = p * n - i;
  const fadeIn = i === 0 ? 1 : clamp((local + FADE) / FADE, 0, 1);
  const fadeOut = i === n - 1 ? 1 : clamp((1 + FADE - local) / FADE, 0, 1);
  return Math.min(fadeIn, fadeOut);
}

// Writes chapter opacity and the counter straight to the DOM on each scroll frame.
function paint(root, p, pinned) {
  if (!root) return;
  const chapters = root.querySelectorAll(".v2s-chap");
  chapters.forEach((chap, i) => {
    if (!pinned) {
      chap.style.opacity = "";
      chap.style.transform = "";
      chap.style.visibility = "";
      chap.classList.remove("is-current");
      return;
    }
    const o = chapterOpacity(i, CHAPTERS, p);
    chap.style.opacity = o.toFixed(3);
    chap.style.transform = `translate3d(0,${((1 - o) * 24).toFixed(1)}px,0)`;
    chap.style.visibility = o < 0.01 ? "hidden" : "visible";
    chap.classList.toggle("is-current", o >= 0.5);
  });

  const counter = root.querySelector("[data-v2s-counter]");
  if (counter) {
    // Static layout shows the final value.
    const f = pinned ? clamp(p * CHAPTERS - COUNTER_CHAPTER, 0, 1) : 1;
    const value = Math.round((f * STOP_HOURS * COST_PER_HOUR) / 100) * 100;
    counter.textContent = "\u20B9 " + formatIndian(value);
  }
}

export default function V2Story() {
  const rootRef = useRef(null);

  useScrollStory(rootRef, {
    onProgress: (p, { pinned }) => paint(rootRef.current, p, pinned),
  });

  return (
    <section ref={rootRef} className="v2-story" data-pin-story data-pin-steps="4" aria-label="Why a stopped line hurts">
        <div className="pin-stage v2s-stage">
          <nav className="v2s-dots" aria-label="Story chapters">
            <span className="v2s-dot" aria-hidden="true"></span>
            <span className="v2s-dot" aria-hidden="true"></span>
            <span className="v2s-dot" aria-hidden="true"></span>
            <span className="v2s-dot" aria-hidden="true"></span>
          </nav>
          <article className="pin-step v2s-chap" data-chap="0">
            <div className="v2s-copy">
              <p className="v2s-kicker">01 &middot; The line stops</p>
              <h2 className="v2s-title">One missing part, and the whole line stops.</h2>
              <p className="v2s-body">A single sensor fault or a late part halts the belt. Every station waits, and nothing ships.</p>
            </div>
            <div className="v2s-art v2s-art-stop" aria-hidden="true">
              <div className="clay v2s-belt">
                <span className="clay v2s-part v2s-part-a"></span>
                <span className="clay v2s-part v2s-part-b"></span>
                <span className="clay v2s-part v2s-part-c"></span>
                <span className="clay v2s-stopbar"><b>STOP</b></span>
              </div>
              <div className="clay v2s-pedestal"></div>
            </div>
          </article>
          <article className="pin-step v2s-chap" data-chap="1">
            <div className="v2s-copy">
              <p className="v2s-kicker">02 &middot; Every hour costs money</p>
              <h2 className="v2s-title">Each idle hour leaks money from the plant.</h2>
              <p className="v2s-body">Lost output, idle crews and rework add up fast. Keep scrolling and watch the loss count up.</p>
            </div>
            <div className="v2s-art v2s-art-cost" aria-hidden="true">
              <div className="clay v2s-clock">
                <span className="v2s-hand v2s-hand-h"></span>
                <span className="v2s-hand v2s-hand-m"></span>
                <span className="v2s-hub"></span>
              </div>
              <div className="v2s-coins">
                <span className="clay v2s-coin"></span>
                <span className="clay v2s-coin"></span>
                <span className="clay v2s-coin"></span>
                <span className="clay v2s-coin"></span>
              </div>
              <div className="clay v2s-counter" role="status" aria-live="polite">
                <span className="v2s-counter-label">Loss this stoppage</span>
                <span className="v2s-counter-value" data-v2s-counter>&#8377; 0</span>
                <span className="v2s-counter-note">&#8377;1,20,000 per hour &middot; illustrative</span>
              </div>
            </div>
          </article>
          <article className="pin-step v2s-chap" data-chap="2">
            <div className="v2s-copy">
              <p className="v2s-kicker">03 &middot; The part sits 4 km away</p>
              <h2 className="v2s-title">The spare you need is 4 km away.</h2>
              <p className="v2s-body">Finding it, booking transport and fitting it takes hours. SpareSetu points you to the nearest supplier first.</p>
            </div>
            <div className="v2s-art v2s-art-far" aria-hidden="true">
              <div className="clay v2s-factory">
                <span className="v2s-chimney v2s-chimney-a"></span>
                <span className="v2s-chimney v2s-chimney-b"></span>
                <span className="v2s-windows"></span>
              </div>
              <div className="v2s-road">
                <span className="v2s-road-dash"></span>
                <span className="clay v2s-truck">
                  <span className="v2s-wheel v2s-wheel-a"></span>
                  <span className="v2s-wheel v2s-wheel-b"></span>
                </span>
                <span className="v2s-km">4 km</span>
              </div>
              <div className="clay v2s-depot">
                <span className="v2s-crate"></span>
              </div>
            </div>
          </article>
          <article className="pin-step v2s-chap" data-chap="3">
            <div className="v2s-copy">
              <p className="v2s-kicker">04 &middot; The line restarts</p>
              <h2 className="v2s-title">Part in, switch on, line running again.</h2>
              <p className="v2s-body">The moment the spare arrives, production restarts and the loss counter stops.</p>
            </div>
            <div className="v2s-art v2s-art-restart" aria-hidden="true">
              <div className="clay v2s-belt v2s-belt-run">
                <span className="v2s-stripes"></span>
                <span className="clay v2s-part v2s-part-run v2s-run-1"></span>
                <span className="clay v2s-part v2s-part-run v2s-run-2"></span>
                <span className="clay v2s-part v2s-part-run v2s-run-3"></span>
              </div>
              <div className="clay v2s-switch">
                <span className="clay v2s-knob"></span>
              </div>
              <span className="v2s-live"><i></i> Line running</span>
            </div>
          </article>
        </div>

    </section>
  );
}
