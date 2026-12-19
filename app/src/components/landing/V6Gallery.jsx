import { useEffect, useRef } from 'react';
import './V6Gallery.css';

// SpareSetu v6: spare-parts horizontal gallery. Ported from web/sections/v6-gallery.js.
// Desktop: the vertical scroll of the tall scroller maps to progress and moves the track sideways
//          (sticky stage, transform only).
// Mobile (<= 720px) and reduced motion: no transform. The viewport scrolls horizontally with
//          scroll-snap, and progress reads from viewport.scrollLeft.
// Keyboard: Left/Right arrows, Home and End move between cards. Prev/Next buttons also work.
// Progress, the active card and button states are written straight to the DOM from one rAF loop,
// so the gallery does not re-render React on every scroll frame.

const STATIC_QUERY = '(max-width: 720px), (prefers-reduced-motion: reduce)';
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export default function V6Gallery() {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;

    const scroller = root.querySelector('[data-vgal-scroller]');
    const viewport = root.querySelector('[data-vgal-viewport]');
    const track = root.querySelector('[data-vgal-track]');
    const prevBtn = root.querySelector('[data-vgal-prev]');
    const nextBtn = root.querySelector('[data-vgal-next]');
    const bar = root.querySelector('[data-vgal-bar]');
    const fill = root.querySelector('[data-vgal-fill]');
    if (!scroller || !viewport || !track) return undefined;

    const items = Array.from(track.children);
    const cards = Array.from(track.querySelectorAll('[data-vgal-card]'));
    const count = cards.length;
    if (count === 0) return undefined;

    const staticMQ = window.matchMedia(STATIC_QUERY);
    const reducedMQ = window.matchMedia(REDUCED_QUERY);
    const controller = new AbortController();
    const { signal } = controller;

    let shift = 0; // horizontal overflow of the track, in px (desktop only)
    let progress = 0; // 0..1
    let activeIndex = -1;
    let frame = 0;

    const isStatic = () => staticMQ.matches;
    const prefersReduced = () => reducedMQ.matches;
    const trackPad = () => parseFloat(getComputedStyle(track).paddingLeft) || 0;

    // Desktop: size the scroller so the vertical scroll covers the horizontal overflow.
    function measure() {
      if (isStatic()) {
        scroller.style.height = '';
        track.style.transform = '';
        shift = 0;
      } else {
        shift = Math.max(0, track.scrollWidth - viewport.clientWidth);
        scroller.style.height = `${window.innerHeight + shift}px`;
      }
      update();
    }

    function setProgress(p) {
      progress = clamp(p, 0, 1);

      if (fill) fill.style.width = `${(progress * 100).toFixed(2)}%`;
      if (bar) bar.setAttribute('aria-valuenow', String(Math.round(progress * 100)));

      const idx = Math.round(progress * (count - 1));
      if (idx !== activeIndex) {
        activeIndex = idx;
        cards.forEach((card, i) => {
          const on = i === idx;
          card.classList.toggle('is-active', on);
          if (on) card.setAttribute('aria-current', 'true');
          else card.removeAttribute('aria-current');
        });
      }

      if (prevBtn) prevBtn.disabled = progress <= 0.001;
      if (nextBtn) nextBtn.disabled = progress >= 0.999;
    }

    // Read the scroll position and apply it.
    function update() {
      if (isStatic()) {
        const range = viewport.scrollWidth - viewport.clientWidth;
        setProgress(range > 0 ? viewport.scrollLeft / range : 0);
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const p = shift > 0 ? -rect.top / shift : 0;
      setProgress(p);
      track.style.transform = `translate3d(${(-progress * shift).toFixed(2)}px, 0, 0)`;
    }

    // Runs at most once per animation frame.
    function requestUpdate() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    }

    // Move so that card `index` is at the left edge. Works for both layouts.
    function scrollToIndex(index) {
      const i = clamp(index, 0, count - 1);
      const item = items[i];
      const behavior = prefersReduced() ? 'auto' : 'smooth';
      const left = Math.max(0, item.offsetLeft - trackPad());

      if (isStatic()) {
        viewport.scrollTo({ left, behavior });
        return;
      }

      const targetP = clamp(left / (shift || 1), 0, 1);
      const top = window.scrollY + scroller.getBoundingClientRect().top + targetP * shift;
      window.scrollTo({ top, behavior });
    }

    function focusIndex(index) {
      const i = clamp(index, 0, count - 1);
      cards[i].focus({ preventScroll: true });
      scrollToIndex(i);
    }

    function currentIndex() {
      return activeIndex < 0 ? 0 : activeIndex;
    }

    // Keyboard: arrows, Home and End move between cards. Vertical keys still scroll the page.
    track.addEventListener('keydown', (event) => {
      const card = event.target.closest && event.target.closest('[data-vgal-card]');
      if (!card) return;
      const index = cards.indexOf(card);
      if (index < 0) return;

      let next = null;
      switch (event.key) {
        case 'ArrowRight':
        case 'Right':
          next = index + 1;
          break;
        case 'ArrowLeft':
        case 'Left':
          next = index - 1;
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = count - 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      focusIndex(clamp(next, 0, count - 1));
    }, { signal });

    // Focus from Tab or a click brings the focused card into the matching position.
    track.addEventListener('focusin', (event) => {
      const card = event.target.closest && event.target.closest('[data-vgal-card]');
      if (!card) return;
      const index = cards.indexOf(card);
      if (index >= 0 && !isStatic()) scrollToIndex(index);
    }, { signal });

    if (prevBtn) {
      prevBtn.addEventListener('click', () => scrollToIndex(currentIndex() - 1), { signal });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', () => scrollToIndex(currentIndex() + 1), { signal });
    }

    if (bar) {
      bar.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault();
          scrollToIndex(currentIndex() + 1);
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault();
          scrollToIndex(currentIndex() - 1);
        }
      }, { signal });
    }

    window.addEventListener('scroll', requestUpdate, { passive: true, signal });
    viewport.addEventListener('scroll', requestUpdate, { passive: true, signal });
    window.addEventListener('resize', requestUpdate, { signal });

    const onMediaChange = () => measure();
    staticMQ.addEventListener('change', onMediaChange);

    measure();

    return () => {
      controller.abort();
      if (frame) cancelAnimationFrame(frame);
      staticMQ.removeEventListener('change', onMediaChange);
      scroller.style.height = '';
      track.style.transform = '';
    };
  }, []);

  return (
    <>
      <svg className="vgal-defs" width="0" height="0" aria-hidden="true">
        <defs>
          <radialGradient id="vg-g-green" cx="35%" cy="28%" r="75%">
            <stop offset="0" stopColor="#a78bfa"/>
            <stop offset="0.45" stopColor="#6d28d9"/>
            <stop offset="1" stopColor="#d8c7f5"/>
          </radialGradient>
          <radialGradient id="vg-g-steel" cx="35%" cy="28%" r="75%">
            <stop offset="0" stopColor="#f2f6f9"/>
            <stop offset="0.5" stopColor="#6d5c8a"/>
            <stop offset="1" stopColor="#c4b5fd"/>
          </radialGradient>
          <radialGradient id="vg-g-slate" cx="35%" cy="28%" r="80%">
            <stop offset="0" stopColor="#e4ebf1"/>
            <stop offset="0.55" stopColor="#6d5c8a"/>
            <stop offset="1" stopColor="#6d5c8a"/>
          </radialGradient>
          <radialGradient id="vg-g-amber" cx="35%" cy="28%" r="75%">
            <stop offset="0" stopColor="#ede9fe"/>
            <stop offset="0.5" stopColor="#6d28d9"/>
            <stop offset="1" stopColor="#4c1d95"/>
          </radialGradient>
          <radialGradient id="vg-g-rubber" cx="35%" cy="28%" r="75%">
            <stop offset="0" stopColor="#6d5c8a"/>
            <stop offset="0.5" stopColor="#e4e2e8"/>
            <stop offset="1" stopColor="#f1eff4"/>
          </radialGradient>
          <filter id="vg-f-soft" x="-25%" y="-25%" width="150%" height="170%">
            <feDropShadow dx="0" dy="7" stdDeviation="5" floodColor="#faf8ff" floodOpacity="0.6"/>
          </filter>
        </defs>
      </svg>

      <section ref={rootRef} className="vgal" aria-labelledby="vgal-title" data-vgal>
        <div className="vgal-scroller" data-vgal-scroller>
          <div className="vgal-sticky" data-vgal-sticky>

            <header className="vgal-head">
              <p className="vgal-eyebrow">Spare parts catalogue</p>
              <h2 className="vgal-title" id="vgal-title">The small parts that stop a line</h2>
              <p className="vgal-lead">Scroll to browse. Each part is a category your team can source nearby.</p>
            </header>

            <div className="vgal-viewport" data-vgal-viewport>
              <ol className="vgal-track" data-vgal-track>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n1">
                    <span className="vgal-index">01 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s1">
                        <title id="vgal-s1">Bearing: clay drawing of a ball bearing</title>
                        <ellipse cx="100" cy="178" rx="64" ry="9" fill="#faf8ff" opacity="0.5"/>
                        <g filter="url(#vg-f-soft)">
                          <circle cx="100" cy="100" r="72" fill="url(#vg-g-steel)"/>
                          <circle cx="100" cy="100" r="60" fill="#4c3a7a"/>
                          <circle cx="100" cy="50" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="150" cy="100" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="100" cy="150" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="50" cy="100" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="135.4" cy="64.6" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="135.4" cy="135.4" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="64.6" cy="135.4" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="64.6" cy="64.6" r="11" fill="url(#vg-g-steel)"/>
                          <circle cx="100" cy="100" r="38" fill="url(#vg-g-steel)"/>
                          <circle cx="100" cy="100" r="19" fill="#4c3a7a"/>
                        </g>
                        <path d="M42 82 A 62 62 0 0 1 96 38" fill="none" stroke="#5b4e7a" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Rotating</p>
                      <h3 className="vgal-name" id="vgal-n1">Bearing</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> conveyor rollers, motor shafts and gearbox input shafts. Example: 6205, 25 x 52 x 15 mm.</p>
                    </div>
                  </article>
                </li>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n2">
                    <span className="vgal-index">02 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s2">
                        <title id="vgal-s2">Belt: clay drawing of a V-belt around two pulleys</title>
                        <ellipse cx="100" cy="178" rx="70" ry="9" fill="#faf8ff" opacity="0.5"/>
                        <g filter="url(#vg-f-soft)">
                          <circle cx="58" cy="100" r="42" fill="url(#vg-g-steel)"/>
                          <circle cx="142" cy="100" r="42" fill="url(#vg-g-steel)"/>
                          <path d="M58 60 H142 A40 40 0 0 1 142 140 H58 A40 40 0 0 1 58 60 Z" fill="none" stroke="#ebe9ef" strokeWidth="22" strokeLinejoin="round"/>
                          <path d="M58 60 H142 A40 40 0 0 1 142 140 H58 A40 40 0 0 1 58 60 Z" fill="none" stroke="#dcd9e2" strokeWidth="3" strokeDasharray="4 7"/>
                          <circle cx="58" cy="100" r="11" fill="#4c3a7a"/>
                          <circle cx="142" cy="100" r="11" fill="#4c3a7a"/>
                        </g>
                        <path d="M72 46 H128" stroke="#5b4e7a" strokeOpacity="0.3" strokeWidth="4" strokeLinecap="round"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Drive</p>
                      <h3 className="vgal-name" id="vgal-n2">Belt</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> fans, compressors and pumps. Check tension and cracks every shift.</p>
                    </div>
                  </article>
                </li>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n3">
                    <span className="vgal-index">03 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s3">
                        <title id="vgal-s3">Sensor: clay drawing of an inductive proximity sensor</title>
                        <ellipse cx="100" cy="178" rx="60" ry="9" fill="#faf8ff" opacity="0.5"/>
                        <path d="M100 128 C100 162 126 160 150 170" fill="none" stroke="#ebe9ef" strokeWidth="9" strokeLinecap="round"/>
                        <g filter="url(#vg-f-soft)">
                          <rect x="78" y="26" width="44" height="42" rx="8" fill="url(#vg-g-steel)"/>
                          <ellipse cx="100" cy="26" rx="22" ry="8" fill="#4c3a7a"/>
                          <rect x="52" y="60" width="96" height="72" rx="16" fill="url(#vg-g-slate)"/>
                          <circle cx="66" cy="74" r="3.5" fill="#6d5c8a"/>
                          <circle cx="134" cy="74" r="3.5" fill="#6d5c8a"/>
                          <circle cx="66" cy="118" r="3.5" fill="#6d5c8a"/>
                          <circle cx="134" cy="118" r="3.5" fill="#6d5c8a"/>
                        </g>
                        <circle cx="100" cy="96" r="11" fill="#6d28d9" opacity="0.35"/>
                        <circle cx="100" cy="96" r="7" fill="url(#vg-g-green)"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Detection</p>
                      <h3 className="vgal-name" id="vgal-n3">Sensor</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> inductive proximity sensors on presses, CNC and conveyor end stops.</p>
                    </div>
                  </article>
                </li>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n4">
                    <span className="vgal-index">04 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s4">
                        <title id="vgal-s4">Valve: clay drawing of a 1/2 inch ball valve</title>
                        <ellipse cx="100" cy="178" rx="82" ry="9" fill="#faf8ff" opacity="0.5"/>
                        <g filter="url(#vg-f-soft)">
                          <rect x="18" y="92" width="164" height="18" rx="7" fill="url(#vg-g-steel)"/>
                          <rect x="14" y="84" width="12" height="34" rx="4" fill="url(#vg-g-steel)"/>
                          <rect x="174" y="84" width="12" height="34" rx="4" fill="url(#vg-g-steel)"/>
                          <rect x="70" y="76" width="60" height="52" rx="14" fill="url(#vg-g-amber)"/>
                          <rect x="93" y="42" width="14" height="40" rx="4" fill="url(#vg-g-steel)"/>
                          <rect x="62" y="30" width="76" height="16" rx="8" fill="url(#vg-g-green)"/>
                        </g>
                        <path d="M78 36 H118" stroke="#5b4e7a" strokeOpacity="0.45" strokeWidth="4" strokeLinecap="round"/>
                        <path d="M80 112 H120" stroke="#5b4e7a" strokeOpacity="0.3" strokeWidth="4" strokeLinecap="round"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Flow control</p>
                      <h3 className="vgal-name" id="vgal-n4">Valve</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> isolating compressed air, water and steam lines during repairs.</p>
                    </div>
                  </article>
                </li>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n5">
                    <span className="vgal-index">05 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s5">
                        <title id="vgal-s5">Motor: clay drawing of a three-phase induction motor</title>
                        <ellipse cx="100" cy="178" rx="78" ry="9" fill="#faf8ff" opacity="0.5"/>
                        <g filter="url(#vg-f-soft)">
                          <rect x="26" y="70" width="118" height="62" rx="14" fill="url(#vg-g-slate)"/>
                          <rect x="144" y="90" width="26" height="22" rx="4" fill="url(#vg-g-steel)"/>
                          <rect x="168" y="78" width="9" height="46" rx="3" fill="url(#vg-g-steel)"/>
                          <rect x="66" y="40" width="48" height="32" rx="7" fill="url(#vg-g-steel)"/>
                          <rect x="44" y="132" width="16" height="12" rx="3" fill="#ebe9ef"/>
                          <rect x="114" y="132" width="16" height="12" rx="3" fill="#ebe9ef"/>
                        </g>
                        <g fill="#6d5c8a" opacity="0.8">
                          <rect x="42" y="78" width="5" height="46" rx="2"/>
                          <rect x="56" y="78" width="5" height="46" rx="2"/>
                          <rect x="70" y="78" width="5" height="46" rx="2"/>
                          <rect x="84" y="78" width="5" height="46" rx="2"/>
                          <rect x="98" y="78" width="5" height="46" rx="2"/>
                          <rect x="112" y="78" width="5" height="46" rx="2"/>
                        </g>
                        <circle cx="78" cy="56" r="3" fill="#6d5c8a"/>
                        <circle cx="98" cy="56" r="3" fill="#6d5c8a"/>
                        <path d="M36 80 H128" stroke="#5b4e7a" strokeOpacity="0.3" strokeWidth="4" strokeLinecap="round"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Power</p>
                      <h3 className="vgal-name" id="vgal-n5">Motor</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> pumps, blowers, mixers and conveyors. Common ratings 0.75 to 22 kW.</p>
                    </div>
                  </article>
                </li>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n6">
                    <span className="vgal-index">06 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s6">
                        <title id="vgal-s6">Gearbox: clay drawing of two meshing gears in a housing</title>
                        <ellipse cx="100" cy="178" rx="82" ry="9" fill="#faf8ff" opacity="0.5"/>
                        <g filter="url(#vg-f-soft)">
                          <rect x="16" y="54" width="168" height="92" rx="20" fill="url(#vg-g-slate)"/>
                          <circle cx="74" cy="100" r="34" fill="none" stroke="url(#vg-g-steel)" strokeWidth="14" strokeDasharray="7 7"/>
                          <circle cx="74" cy="100" r="28" fill="url(#vg-g-steel)"/>
                          <circle cx="74" cy="100" r="8" fill="#ebe9ef"/>
                          <circle cx="128" cy="100" r="28" fill="none" stroke="url(#vg-g-amber)" strokeWidth="13" strokeDasharray="6 6"/>
                          <circle cx="128" cy="100" r="22" fill="url(#vg-g-amber)"/>
                          <circle cx="128" cy="100" r="7" fill="#ebe9ef"/>
                        </g>
                        <path d="M30 70 H90" stroke="#5b4e7a" strokeOpacity="0.35" strokeWidth="4" strokeLinecap="round"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Transmission</p>
                      <h3 className="vgal-name" id="vgal-n6">Gearbox</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> mixers, extruders and hoists. Steps speed down and raises torque.</p>
                    </div>
                  </article>
                </li>

                <li className="vgal-item">
                  <article className="vgal-card" tabIndex="0" data-vgal-card aria-labelledby="vgal-n7">
                    <span className="vgal-index">07 / 07</span>
                    <figure className="vgal-art">
                      <svg viewBox="0 0 200 200" role="img" aria-labelledby="vgal-s7">
                        <title id="vgal-s7">O-ring: clay drawing of a rubber O-ring</title>
                        <ellipse cx="100" cy="178" rx="58" ry="8" fill="#faf8ff" opacity="0.5"/>
                        <g filter="url(#vg-f-soft)">
                          <circle cx="100" cy="100" r="52" fill="none" stroke="url(#vg-g-rubber)" strokeWidth="32"/>
                        </g>
                        <path d="M68 68 A 50 50 0 0 1 100 50" fill="none" stroke="#5b4e7a" strokeOpacity="0.35" strokeWidth="6" strokeLinecap="round"/>
                        <circle cx="100" cy="100" r="52" fill="none" stroke="#faf8ff" strokeOpacity="0.25" strokeWidth="2"/>
                      </svg>
                    </figure>
                    <div className="vgal-body">
                      <p className="vgal-cat">Sealing</p>
                      <h3 className="vgal-name" id="vgal-n7">O-ring</h3>
                      <p className="vgal-use"><strong>Typical use:</strong> sealing hydraulic cylinders, pumps and flanges. Replace on every teardown.</p>
                    </div>
                  </article>
                </li>

              </ol>
            </div>

            <nav className="vgal-controls" aria-label="Gallery navigation">
              <button type="button" className="vgal-btn" data-vgal-prev aria-label="Previous part">← Prev</button>
              <div className="vgal-bar" role="progressbar" aria-label="Gallery progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-vgal-bar>
                <span className="vgal-bar-fill" data-vgal-fill></span>
              </div>
              <button type="button" className="vgal-btn" data-vgal-next aria-label="Next part">Next →</button>
            </nav>

          </div>
        </div>
      </section>
    </>
  );
}
