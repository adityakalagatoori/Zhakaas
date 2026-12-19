import { useEffect, useRef } from 'react';
import './V7Compare.css';

// SpareSetu v7: before and after comparison with a draggable divider. Ported from web/sections/v7-compare.js.
// Drag anywhere on the stage (pointer), or focus the handle and use the arrow keys, Home and End.
// The divider sets --v7c-pos on the stage; the "after" panel is clipped from the left by that value.
// An intro sweep runs once when the widget scrolls into view. Reduced motion skips the sweep.

const MIN = 0;
const MAX = 100;
const STEP = 2;
const BIG_STEP = 10;
const START = 50;
const INTRO_MS = 900;
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

const clamp = (v) => {
  if (Number.isNaN(v)) return START;
  return Math.max(MIN, Math.min(MAX, v));
};

export default function V7Compare() {
  const rootRef = useRef(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const stage = root.querySelector('[data-v7c-stage]');
    const handle = root.querySelector('[data-v7c-divider]');
    if (!stage || !handle) return undefined;

    const reduceQuery = window.matchMedia(REDUCED_QUERY);
    const prefersReducedMotion = () => reduceQuery.matches;
    const controller = new AbortController();
    const { signal } = controller;

    let pos = clamp(parseFloat(handle.getAttribute('aria-valuenow')));
    let dragging = false;
    let pointerId = null;
    let introFrame = 0;
    let io = null;

    function render(value) {
      pos = clamp(value);
      const rounded = Math.round(pos);
      stage.style.setProperty('--v7c-pos', `${pos.toFixed(2)}%`);
      handle.setAttribute('aria-valuenow', String(rounded));
      handle.setAttribute('aria-valuetext', `${rounded}% after shown`);
    }

    function valueFromClientX(clientX) {
      const rect = stage.getBoundingClientRect();
      if (!rect.width) return pos;
      return ((clientX - rect.left) / rect.width) * 100;
    }

    function stopIntro() {
      if (introFrame) {
        cancelAnimationFrame(introFrame);
        introFrame = 0;
      }
    }

    // Pointer: drag anywhere on the stage, touch friendly.
    stage.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      stopIntro();
      dragging = true;
      pointerId = event.pointerId;
      try { stage.setPointerCapture(pointerId); } catch (e) { /* older browsers */ }
      root.classList.add('is-dragging');
      handle.focus({ preventScroll: true });
      render(valueFromClientX(event.clientX));
      event.preventDefault();
    }, { signal });

    stage.addEventListener('pointermove', (event) => {
      if (!dragging || event.pointerId !== pointerId) return;
      render(valueFromClientX(event.clientX));
    }, { signal });

    function endDrag(event) {
      if (!dragging) return;
      if (event && event.pointerId !== pointerId) return;
      dragging = false;
      try { stage.releasePointerCapture(pointerId); } catch (e) { /* already released */ }
      pointerId = null;
      root.classList.remove('is-dragging');
    }

    stage.addEventListener('pointerup', endDrag, { signal });
    stage.addEventListener('pointercancel', endDrag, { signal });
    stage.addEventListener('lostpointercapture', endDrag, { signal });

    // Keyboard: role slider.
    handle.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? BIG_STEP : STEP;
      let next = null;
      switch (event.key) {
        case 'ArrowLeft':
        case 'ArrowDown':
          next = pos - step;
          break;
        case 'ArrowRight':
        case 'ArrowUp':
          next = pos + step;
          break;
        case 'PageDown':
          next = pos - BIG_STEP;
          break;
        case 'PageUp':
          next = pos + BIG_STEP;
          break;
        case 'Home':
          next = MIN;
          break;
        case 'End':
          next = MAX;
          break;
        default:
          return;
      }
      stopIntro();
      event.preventDefault();
      render(next);
    }, { signal });

    // Intro sweep: starts a little to the left, then settles at the default value.
    function introSweep() {
      if (prefersReducedMotion()) return;
      const startPos = Math.min(pos, 30);
      let startTime = null;
      render(startPos);
      const frame = (ts) => {
        if (startTime === null) startTime = ts;
        const t = Math.min(1, (ts - startTime) / INTRO_MS);
        const eased = 1 - Math.pow(1 - t, 3);
        render(startPos + (START - startPos) * eased);
        introFrame = t < 1 ? requestAnimationFrame(frame) : 0;
      };
      introFrame = requestAnimationFrame(frame);
    }

    render(Number.isNaN(pos) ? START : pos);

    if ('IntersectionObserver' in window && !prefersReducedMotion()) {
      io = new IntersectionObserver((entries) => {
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            io.disconnect();
            introSweep();
            break;
          }
        }
      }, { threshold: 0.35 });
      io.observe(root);
    }

    return () => {
      controller.abort();
      stopIntro();
      if (io) io.disconnect();
    };
  }, []);

  return (
    <>
      <section ref={rootRef} className="v7c" aria-labelledby="v7c-title">
        <header className="v7c-head">
          <p className="v7c-kicker">Before and after (पहले और बाद में)</p>
          <h2 id="v7c-title" className="v7c-title">One small part, two very different days (एक छोटे पुर्ज़े से दो अलग दिन)</h2>
          <p className="v7c-sub">Drag the divider to see the same breakdown handled the old way and the SpareSetu way. (डिवाइडर खींचकर देखें कि पुराना तरीका और SpareSetu तरीका कैसे अलग है।)</p>
        </header>

        <div className="v7c-stage" data-v7c-stage>

          {/* BEFORE panel (full width, sits underneath) */}
          <div className="v7c-panel v7c-before" data-v7c-panel="before">
            <span className="v7c-tag v7c-tag-before">Before (पहले)</span>
            <svg className="v7c-art" viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <defs>
                <linearGradient id="v7c-b-belt" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#6d5c8a"/>
                  <stop offset="1" stopColor="#5f5078"/>
                </linearGradient>
                <linearGradient id="v7c-b-body" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#6d5c8a"/>
                  <stop offset="1" stopColor="#685884"/>
                </linearGradient>
                <radialGradient id="v7c-b-stop" cx="0.35" cy="0.3" r="0.8">
                  <stop offset="0" stopColor="#ede9fe"/>
                  <stop offset="0.5" stopColor="#6d28d9"/>
                  <stop offset="1" stopColor="#4c1d95"/>
                </radialGradient>
                <linearGradient id="v7c-b-paper" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#fbf7ee"/>
                  <stop offset="1" stopColor="#e4dccb"/>
                </linearGradient>
                <filter id="v7c-b-soft" x="-20%" y="-20%" width="140%" height="150%">
                  <feDropShadow dx="0" dy="6" stdDeviation="6" floodColor="#faf8ff" floodOpacity="0.45"/>
                </filter>
              </defs>
              {/* backdrop clay tile */}
              <rect x="8" y="8" width="384" height="244" rx="34" fill="#ebe9ee"/>
              {/* stopped conveyor */}
              <rect x="30" y="178" width="340" height="36" rx="18" fill="url(#v7c-b-belt)" filter="url(#v7c-b-soft)"/>
              <circle cx="52" cy="196" r="9" fill="#d9d6df"/>
              <circle cx="348" cy="196" r="9" fill="#d9d6df"/>
              <path d="M70 186h260M70 206h260" stroke="#6d5c8a" strokeWidth="3" strokeDasharray="10 8" opacity="0.6"/>
              {/* machine body */}
              <rect x="150" y="84" width="122" height="96" rx="26" fill="url(#v7c-b-body)" filter="url(#v7c-b-soft)"/>
              <rect x="162" y="96" width="98" height="18" rx="9" fill="#ffffff" opacity="0.14"/>
              {/* red stop lamp */}
              <circle cx="211" cy="66" r="15" fill="url(#v7c-b-stop)" filter="url(#v7c-b-soft)"/>
              <ellipse cx="205" cy="60" rx="5" ry="3" fill="#5b4e7a" opacity="0.7"/>
              {/* stuck gear */}
              <circle cx="94" cy="132" r="28" fill="#6d5c8a" filter="url(#v7c-b-soft)"/>
              <circle cx="94" cy="132" r="28" fill="none" stroke="#4f4264" strokeWidth="7" strokeDasharray="6 7"/>
              <circle cx="94" cy="132" r="11" fill="#dcd9e2"/>
              {/* X on the bearing */}
              <path d="M84 122l20 20M104 122l-20 20" stroke="#6d28d9" strokeWidth="5" strokeLinecap="round"/>
              {/* paper ledger */}
              <rect x="282" y="34" width="92" height="124" rx="12" fill="url(#v7c-b-paper)" filter="url(#v7c-b-soft)" transform="rotate(-4 328 96)"/>
              <path d="M296 62h64M296 78h64M296 94h50M296 110h58M296 126h40" stroke="#6d5c8a" strokeWidth="3" strokeLinecap="round" transform="rotate(-4 328 96)"/>
              <rect x="292" y="40" width="72" height="10" rx="5" fill="#c9bea9" transform="rotate(-4 328 96)"/>
              {/* red "3 DAYS" stamp */}
              <g transform="rotate(-14 326 118)">
                <rect x="290" y="106" width="76" height="26" rx="6" fill="none" stroke="#6d28d9" strokeWidth="3"/>
                <text x="328" y="125" textAnchor="middle" fontFamily="Arial, sans-serif" fontSize="15" fontWeight="800" fill="#6d28d9">3 DAYS</text>
              </g>
              {/* phone with ringing waves */}
              <rect x="40" y="46" width="52" height="84" rx="14" fill="#6d5c8a" filter="url(#v7c-b-soft)"/>
              <rect x="48" y="58" width="36" height="52" rx="6" fill="#e5e3e9"/>
              <path d="M30 70q-8 12 0 24M18 62q-14 20 0 40" fill="none" stroke="#6d28d9" strokeWidth="4" strokeLinecap="round" opacity="0.85"/>
            </svg>
            <ul className="v7c-facts">
              <li><span className="v7c-dot v7c-dot-bad" aria-hidden="true"></span>Line stopped 3 days (3 दिन तक लाइन बंद)</li>
              <li><span className="v7c-dot v7c-dot-bad" aria-hidden="true"></span>Paper ledger, searched by hand (कागज़ के रजिस्टर से हाथ से खोज)</li>
              <li><span className="v7c-dot v7c-dot-bad" aria-hidden="true"></span>Phone calls to many dealers (कई डीलरों को फ़ोन कॉल)</li>
            </ul>
          </div>

          {/* AFTER panel (clipped by --v7c-pos from the left edge) */}
          <div className="v7c-panel v7c-after" data-v7c-panel="after">
            <span className="v7c-tag v7c-tag-after">After (बाद में)</span>
            <svg className="v7c-art" viewBox="0 0 400 260" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <defs>
                <linearGradient id="v7c-a-belt" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#6316e9"/>
                  <stop offset="1" stopColor="#4a1c9a"/>
                </linearGradient>
                <linearGradient id="v7c-a-body" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#6212ed"/>
                  <stop offset="1" stopColor="#481f8f"/>
                </linearGradient>
                <radialGradient id="v7c-a-lamp" cx="0.35" cy="0.3" r="0.8">
                  <stop offset="0" stopColor="#a78bfa"/>
                  <stop offset="0.5" stopColor="#6d28d9"/>
                  <stop offset="1" stopColor="#d3c1f2"/>
                </radialGradient>
                <linearGradient id="v7c-a-van" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#a78bfa"/>
                  <stop offset="1" stopColor="#3e246b"/>
                </linearGradient>
                <radialGradient id="v7c-a-bearing" cx="0.4" cy="0.35" r="0.8">
                  <stop offset="0" stopColor="#e8f7ff"/>
                  <stop offset="1" stopColor="#6d5c8a"/>
                </radialGradient>
                <filter id="v7c-a-soft" x="-20%" y="-20%" width="140%" height="150%">
                  <feDropShadow dx="0" dy="6" stdDeviation="6" floodColor="#faf8ff" floodOpacity="0.4"/>
                </filter>
              </defs>
              {/* backdrop clay tile */}
              <rect x="8" y="8" width="384" height="244" rx="34" fill="#ebe5f6"/>
              {/* running conveyor with direction chevrons */}
              <rect x="30" y="178" width="340" height="36" rx="18" fill="url(#v7c-a-belt)" filter="url(#v7c-a-soft)"/>
              <circle cx="52" cy="196" r="9" fill="#dbcdf5"/>
              <circle cx="348" cy="196" r="9" fill="#dbcdf5"/>
              <path d="M120 196l10-8v16zM200 196l10-8v16zM280 196l10-8v16z" fill="#a78bfa" opacity="0.8"/>
              {/* machine with green lamp */}
              <rect x="150" y="84" width="122" height="96" rx="26" fill="url(#v7c-a-body)" filter="url(#v7c-a-soft)"/>
              <rect x="162" y="96" width="98" height="18" rx="9" fill="#ffffff" opacity="0.18"/>
              <circle cx="211" cy="66" r="15" fill="url(#v7c-a-lamp)" filter="url(#v7c-a-soft)"/>
              <ellipse cx="205" cy="60" rx="5" ry="3" fill="#5b4e7a" opacity="0.8"/>
              {/* new bearing (clay donut) */}
              <circle cx="94" cy="128" r="26" fill="url(#v7c-a-bearing)" filter="url(#v7c-a-soft)"/>
              <circle cx="94" cy="128" r="10" fill="#ebe5f6"/>
              <circle cx="94" cy="128" r="16" fill="none" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="3"/>
              {/* phone with digital request card */}
              <rect x="40" y="46" width="52" height="84" rx="14" fill="#6d28d9" filter="url(#v7c-a-soft)"/>
              <rect x="48" y="58" width="36" height="52" rx="6" fill="#ede9fe"/>
              <rect x="53" y="66" width="26" height="6" rx="3" fill="#6d28d9"/>
              <rect x="53" y="78" width="26" height="6" rx="3" fill="#d1c2eb"/>
              <circle cx="66" cy="98" r="8" fill="#6d28d9"/>
              <path d="M62 98l3 3 5-6" fill="none" stroke="#e7dcfb" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
              {/* delivery van */}
              <g filter="url(#v7c-a-soft)">
                <rect x="284" y="112" width="84" height="46" rx="12" fill="url(#v7c-a-van)"/>
                <path d="M368 124h14q8 0 10 8v18h-24z" fill="#3d226d"/>
                <rect x="374" y="128" width="12" height="10" rx="3" fill="#48297c"/>
                <rect x="292" y="122" width="48" height="14" rx="6" fill="#6d28d9"/>
                <circle cx="302" cy="162" r="10" fill="#ede9fe"/>
                <circle cx="362" cy="162" r="10" fill="#ede9fe"/>
                <circle cx="302" cy="162" r="4" fill="#6e40bf"/>
                <circle cx="362" cy="162" r="4" fill="#6e40bf"/>
              </g>
              {/* 40 min badge */}
              <g transform="translate(286 44)">
                <rect width="86" height="40" rx="20" fill="#6d28d9" filter="url(#v7c-a-soft)"/>
                <text x="43" y="26" textAnchor="middle" fontFamily="Arial, sans-serif" fontSize="16" fontWeight="800" fill="#ffffff">40 min</text>
              </g>
            </svg>
            <ul className="v7c-facts">
              <li><span className="v7c-dot v7c-dot-good" aria-hidden="true"></span>Matched in 40 minutes (40 मिनट में मिला)</li>
              <li><span className="v7c-dot v7c-dot-good" aria-hidden="true"></span>Digital request in one tap (एक टैप में डिजिटल अनुरोध)</li>
              <li><span className="v7c-dot v7c-dot-good" aria-hidden="true"></span>Delivered same day (उसी दिन डिलीवरी)</li>
            </ul>
          </div>

          {/* Divider: role slider, pointer and keyboard */}
          <div className="v7c-divider" data-v7c-divider role="slider" tabIndex="0"
               aria-label="Compare before and after (पहले और बाद की तुलना करें)"
               aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"
               aria-valuetext="50% after shown">
            <span className="v7c-knob" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22">
                <path d="M9 6l-6 6 6 6M15 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </span>
          </div>
        </div>

        <p className="v7c-hint">Drag, tap, or focus the handle and use the arrow keys, Home and End. (खींचें, टैप करें, या हैंडल पर फ़ोकस करके ← → दबाएँ।)</p>
      </section>
    </>
  );
}
