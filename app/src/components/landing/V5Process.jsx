import { useRef, useState } from "react";
import { prefersReducedMotion, useReveal, useScrollStory } from "../../lib/scroll.js";
import "./V5Process.css";

const STEPS = [
  { label: "Raise request" },
  { label: "Nearby stock matched" },
  { label: "Part delivered" },
];

const sceneClass = (index, step) => (index === step ? "v5p-scene is-on" : "v5p-scene");

export default function V5Process() {
  const rootRef = useRef(null);
  const [step, setStep] = useState(0);

  useReveal(rootRef);
  useScrollStory(rootRef, { onStep: setStep });

  // Dot clicks jump to that step's card; instant under reduced motion.
  const go = (index) => {
    setStep(index);
    const target = rootRef.current?.querySelector(`#v5p-step-${index + 1}`);
    target?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "center",
    });
  };

  const fill = STEPS.length > 1 ? String(step / (STEPS.length - 1)) : "0";

  const rail = (
    <nav className="v5p-rail" aria-label="Process progress">
      <div className="v5p-rail-track" aria-hidden="true"><span className="v5p-rail-fill"></span></div>
      <ol className="v5p-dots">
        {STEPS.map((s, i) => (
          <li key={s.label}>
            <button
              type="button"
              className={"v5p-dot" + (i < step ? " is-done" : "")}
              onClick={() => go(i)}
              aria-label={`Step ${i + 1}: ${s.label}`}
              aria-current={i === step ? "step" : undefined}
            >
              {i + 1}
            </button>
            <span className="v5p-dot-label">{s.label}</span>
          </li>
        ))}
      </ol>
    </nav>
  );

  return (
    <section
      ref={rootRef}
      className="v5p-process"
      id="v5-process"
      data-pin-story
      data-pin-steps="3"
      aria-labelledby="v5p-title"
      style={{ "--v5p-fill": fill }}
    >
        <svg className="v5p-defs" width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
          <defs>
            <radialGradient id="v5p-g-green" cx="35%" cy="28%" r="80%">
              <stop offset="0" stopColor="#a78bfa"/>
              <stop offset=".45" stopColor="#6d28d9"/>
              <stop offset="1" stopColor="#d1bdf4"/>
            </radialGradient>
            <radialGradient id="v5p-g-amber" cx="35%" cy="28%" r="80%">
              <stop offset="0" stopColor="#ede9fe"/>
              <stop offset=".5" stopColor="#6d28d9"/>
              <stop offset="1" stopColor="#4c1d95"/>
            </radialGradient>
            <radialGradient id="v5p-g-surface" cx="30%" cy="22%" r="85%">
              <stop offset="0" stopColor="#dbd0ef"/>
              <stop offset=".6" stopColor="#e7e0f5"/>
              <stop offset="1" stopColor="#ede8f7"/>
            </radialGradient>
            <radialGradient id="v5p-g-base" cx="50%" cy="30%" r="75%">
              <stop offset="0" stopColor="#e3daf3"/>
              <stop offset="1" stopColor="#f3efff"/>
            </radialGradient>
            <radialGradient id="v5p-g-shine" cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="#ffffff" stopOpacity=".55"/>
              <stop offset="1" stopColor="#ffffff" stopOpacity="0"/>
            </radialGradient>
            <filter id="v5p-f-clay" x="-30%" y="-30%" width="160%" height="170%">
              <feDropShadow dx="0" dy="10" stdDeviation="8" floodColor="#faf8ff" floodOpacity=".6"/>
            </filter>
          </defs>
        </svg>
        <div className="v5p-inner">
          <header className="v5p-head" data-reveal="up">
            <p className="v5p-kicker">How it works</p>
            <h2 className="v5p-title" id="v5p-title">From breakdown to back in service</h2>
            <p className="v5p-lede">One request, matched to stock nearby, delivered and closed. Three steps, each one visible as you scroll.</p>
          </header>
          <div className="pin-stage v5p-stage">
            <div className="v5p-visual">
              <div className="v5p-canvas">
                <figure className={sceneClass(0, step)} data-scene="1" aria-hidden={step !== 0}>
                  <svg className="v5p-art" viewBox="0 0 480 420" role="img" aria-labelledby="v5p-s1-t">
                    <title id="v5p-s1-t">Clay clipboard with a request form and an amber machine part</title>
                    <ellipse className="v5p-shadow" cx="240" cy="372" rx="170" ry="20"/>
                    <g className="v5p-float">
                      <rect x="140" y="70" width="200" height="262" rx="34" fill="url(#v5p-g-surface)" stroke="#ddd3f5" strokeWidth="2" filter="url(#v5p-f-clay)"/>
                      <ellipse cx="236" cy="104" rx="70" ry="12" fill="url(#v5p-g-shine)"/>
                      <rect x="200" y="50" width="80" height="40" rx="18" fill="url(#v5p-g-green)" filter="url(#v5p-f-clay)"/>
                      <circle cx="240" cy="70" r="7" fill="#ede8f7"/>
                      <rect x="172" y="132" width="136" height="16" rx="8" fill="#6d28d9" opacity=".9"/>
                      <rect x="172" y="166" width="112" height="13" rx="6.5" fill="#5b4e7a" opacity=".5"/>
                      <rect x="172" y="194" width="136" height="13" rx="6.5" fill="#5b4e7a" opacity=".35"/>
                      <rect x="172" y="222" width="86" height="13" rx="6.5" fill="#5b4e7a" opacity=".35"/>
                      <rect x="172" y="262" width="136" height="36" rx="14" fill="#ede9fe" stroke="#6d28d9" strokeOpacity=".5"/>
                      <text x="240" y="285" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="14" fontWeight="700" letterSpacing="2" fill="#6d28d9">REQUEST</text>
                    </g>
                    <circle className="v5p-ring" cx="352" cy="118" r="54" fill="none" stroke="#6d28d9" strokeOpacity=".45" strokeWidth="3"/>
                    <g className="v5p-float">
                      <circle cx="352" cy="118" r="44" fill="url(#v5p-g-amber)" filter="url(#v5p-f-clay)"/>
                      <polygon points="374,118 363,137 341,137 330,118 341,99 363,99" fill="#4c1d95"/>
                      <circle cx="352" cy="118" r="10" fill="#ede8f7"/>
                    </g>
                    <g className="v5p-float">
                      <circle cx="112" cy="262" r="30" fill="url(#v5p-g-green)" filter="url(#v5p-f-clay)"/>
                      <rect x="97" y="258" width="30" height="8" rx="4" fill="#faf8ff"/>
                      <rect x="108" y="248" width="8" height="28" rx="4" fill="#faf8ff"/>
                    </g>
                  </svg>
                  <figcaption className="v5p-caption"><span>1</span> Raise request</figcaption>
                </figure>
                <figure className={sceneClass(1, step)} data-scene="2" aria-hidden={step !== 1}>
                  <svg className="v5p-art" viewBox="0 0 480 420" role="img" aria-labelledby="v5p-s2-t">
                    <title id="v5p-s2-t">Clay map with three warehouses and a matched green location pin</title>
                    <ellipse cx="240" cy="356" rx="200" ry="40" fill="url(#v5p-g-base)" stroke="#ddd3f5" strokeWidth="2"/>
                    <path className="v5p-dash" d="M240 262 L118 266"/>
                    <path className="v5p-dash" d="M240 262 L372 262"/>
                    <path className="v5p-dash" d="M240 262 L333 176"/>
                    <ellipse className="v5p-ring" cx="240" cy="262" rx="64" ry="15" fill="none" stroke="#6d28d9" strokeWidth="3"/>
                    <g filter="url(#v5p-f-clay)">
                      <rect x="70" y="236" width="96" height="70" rx="16" fill="url(#v5p-g-surface)"/>
                      <rect x="62" y="220" width="112" height="24" rx="12" fill="url(#v5p-g-amber)"/>
                      <rect x="98" y="266" width="40" height="40" rx="8" fill="#ede8f7"/>
                    </g>
                    <g filter="url(#v5p-f-clay)">
                      <rect x="322" y="214" width="100" height="92" rx="18" fill="url(#v5p-g-surface)"/>
                      <rect x="314" y="198" width="116" height="24" rx="12" fill="url(#v5p-g-green)"/>
                      <rect x="364" y="258" width="36" height="48" rx="8" fill="#ede8f7"/>
                    </g>
                    <g filter="url(#v5p-f-clay)">
                      <rect x="296" y="112" width="74" height="66" rx="16" fill="url(#v5p-g-surface)"/>
                      <rect x="290" y="96" width="86" height="22" rx="11" fill="url(#v5p-g-amber)"/>
                    </g>
                    <path d="M240 150 C212 150 194 170 194 196 C194 226 240 262 240 262 C240 262 286 226 286 196 C286 170 268 150 240 150 Z" fill="url(#v5p-g-green)" filter="url(#v5p-f-clay)"/>
                    <circle cx="240" cy="196" r="13" fill="#ede8f7"/>
                    <text x="118" y="336" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="15" fill="#5b4e7a">2.1 km</text>
                    <text x="372" y="336" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="15" fill="#5b4e7a">0.8 km</text>
                    <g className="v5p-pop" filter="url(#v5p-f-clay)">
                      <circle cx="420" cy="150" r="30" fill="url(#v5p-g-green)"/>
                      <path d="M406 150 l10 10 l18 -20" fill="none" stroke="#faf8ff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round"/>
                    </g>
                  </svg>
                  <figcaption className="v5p-caption"><span>2</span> Nearby stock matched</figcaption>
                </figure>
                <figure className={sceneClass(2, step)} data-scene="3" aria-hidden={step !== 2}>
                  <svg className="v5p-art" viewBox="0 0 480 420" role="img" aria-labelledby="v5p-s3-t">
                    <title id="v5p-s3-t">Clay delivery van carrying a parcel, with a completed check badge</title>
                    <ellipse className="v5p-shadow" cx="240" cy="362" rx="200" ry="22"/>
                    <path className="v5p-dash" d="M46 190 H100 M40 226 H104 M60 262 H98" strokeWidth="8" opacity=".45"/>
                    <g className="v5p-float">
                      <rect x="118" y="176" width="204" height="134" rx="30" fill="url(#v5p-g-surface)" stroke="#ddd3f5" strokeWidth="2" filter="url(#v5p-f-clay)"/>
                      <rect x="326" y="214" width="72" height="96" rx="26" fill="url(#v5p-g-surface)" stroke="#ddd3f5" strokeWidth="2" filter="url(#v5p-f-clay)"/>
                      <rect x="342" y="228" width="40" height="30" rx="10" fill="#6d28d9" opacity=".35"/>
                      <rect x="118" y="280" width="204" height="10" rx="5" fill="#6d28d9" opacity=".5"/>
                      <circle cx="176" cy="316" r="30" fill="#ede8f7" stroke="#6d28d9" strokeWidth="6"/>
                      <circle cx="360" cy="316" r="30" fill="#ede8f7" stroke="#6d28d9" strokeWidth="6"/>
                    </g>
                    <g className="v5p-float">
                      <rect x="146" y="112" width="128" height="90" rx="16" fill="url(#v5p-g-amber)" filter="url(#v5p-f-clay)"/>
                      <rect x="204" y="112" width="16" height="90" fill="#ede9fe" opacity=".85"/>
                    </g>
                    <g className="v5p-pop" filter="url(#v5p-f-clay)">
                      <circle cx="404" cy="96" r="40" fill="url(#v5p-g-green)"/>
                      <path d="M386 96 l13 13 l24 -28" fill="none" stroke="#faf8ff" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round"/>
                    </g>
                  </svg>
                  <figcaption className="v5p-caption"><span>3</span> Part delivered</figcaption>
                </figure>
              </div>
              {rail}
            </div>
            <div className="v5p-steps">
              <article className="pin-step v5p-step" id="v5p-step-1">
                <p className="v5p-num">Step 1 of 3</p>
                <h3>Raise request</h3>
                <p>Tell us which part you need. Add the machine make, the model number and a photo or serial. Set how urgent it is, and the search starts straight away.</p>
                <ul className="v5p-points">
                  <li>Photo, model number or serial</li>
                  <li>Urgency: today, this week or planned</li>
                  <li>Delivery location pinned on the map</li>
                </ul>
              </article>
              <article className="pin-step v5p-step" id="v5p-step-2">
                <p className="v5p-num">Step 2 of 3</p>
                <h3>Nearby stock matched</h3>
                <p>SpareSetu checks stock at workshops, suppliers and recyclers within your radius. Each match shows condition, price and distance, so you choose what fits.</p>
                <ul className="v5p-points">
                  <li>Ranked by distance and condition</li>
                  <li>Compatible alternatives when the exact part is out</li>
                  <li>Nothing is reserved until the supplier confirms</li>
                </ul>
              </article>
              <article className="pin-step v5p-step" id="v5p-step-3">
                <p className="v5p-num">Step 3 of 3</p>
                <h3>Part delivered</h3>
                <p>The supplier packs and dispatches the part. Track it to your door, confirm receipt with a photo, and the request closes with a clear record for your team.</p>
                <ul className="v5p-points">
                  <li>Live tracking from dispatch to door</li>
                  <li>Proof of delivery with a photo</li>
                  <li>Full history kept for audits</li>
                </ul>
              </article>
            </div>
          </div>
        </div>

    </section>
  );
}
