import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import './V10Footer.css';

// SpareSetu v10 footer: clay gears band, link columns, English / Hindi toggle, back-to-top.
// Ported from web/sections/v10-footer.js. Gears turn with the window scroll offset; reduced motion
// freezes them and removes the scroll listener. The language choice is saved in localStorage and
// announced as a `sparesetu:lang` document event, as the original footer did.

const LANG_KEY = 'sparesetu.lang';
// Degrees of gear rotation per CSS pixel scrolled (base speed 1).
const DEG_PER_PX = 0.12;
const REDUCED_QUERY = '(prefers-reduced-motion: reduce)';

const STRINGS = {
  en: {
    tagline: 'Find the spare part nearby. Cut downtime.',
    linksHeading: 'Explore',
    factory: 'Factory',
    supplier: 'Supplier',
    ops: 'Ops',
    map: 'Map',
    contactHeading: 'Contact',
    contactPending: 'Contact details will be added here.',
    phoneLabel: 'Phone',
    emailLabel: 'Email',
    notSet: 'not set',
    langHeading: 'Language',
    toTop: 'Back to top',
    copyNote: 'Built for factory uptime.',
  },
  hi: {
    tagline: 'पास का स्पेयर पार्ट खोजें। डाउनटाइम घटाएँ।',
    linksHeading: 'खोजें',
    factory: 'कारखाना',
    supplier: 'आपूर्तिकर्ता',
    ops: 'संचालन',
    map: 'नक्शा',
    contactHeading: 'संपर्क',
    contactPending: 'संपर्क विवरण यहाँ जोड़े जाएँगे।',
    phoneLabel: 'फ़ोन',
    emailLabel: 'ईमेल',
    notSet: 'उपलब्ध नहीं',
    langHeading: 'भाषा',
    toTop: 'ऊपर जाएँ',
    copyNote: 'फ़ैक्टरी का चालू समय बढ़ाने के लिए बनाया गया।',
  },
};

function readSavedLang() {
  try {
    const v = window.localStorage.getItem(LANG_KEY);
    return v === 'hi' || v === 'en' ? v : null;
  } catch (_) {
    return null;
  }
}

function saveLang(lang) {
  try {
    window.localStorage.setItem(LANG_KEY, lang);
  } catch (_) {
    /* storage may be blocked; the toggle still works for this page */
  }
}

function initialLang() {
  const saved = readSavedLang();
  if (saved) return saved;
  return (document.documentElement.lang || '').slice(0, 2).toLowerCase() === 'hi' ? 'hi' : 'en';
}

export default function V10Footer() {
  const rootRef = useRef(null);
  const [lang, setLang] = useState(initialLang);
  const t = STRINGS[lang] || STRINGS.en;

  // Gear rotation: DOM writes only, driven by one rAF per scroll burst.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const gears = Array.from(root.querySelectorAll('.sv10-gear'));

    const apply = (y) => {
      gears.forEach((g) => {
        const dir = Number(g.getAttribute('data-dir')) || 1;
        const speed = Number(g.getAttribute('data-speed')) || 1;
        const rot = g.querySelector('.sv10-rot');
        if (!rot) return;
        const deg = (y * DEG_PER_PX * speed * dir) % 360;
        rot.style.transform = `rotate(${deg.toFixed(2)}deg)`;
      });
    };

    const mq = window.matchMedia(REDUCED_QUERY);
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        apply(window.scrollY || window.pageYOffset || 0);
      });
    };
    const start = () => {
      window.addEventListener('scroll', onScroll, { passive: true });
      apply(window.scrollY || 0);
    };
    const stop = () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      apply(0);
    };
    const sync = (reduced) => (reduced ? stop() : start());
    sync(mq.matches);

    const onChange = (e) => sync(e.matches);
    mq.addEventListener('change', onChange);

    return () => {
      mq.removeEventListener('change', onChange);
      window.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  const chooseLang = (next) => {
    setLang(next);
    saveLang(next);
    document.dispatchEvent(new CustomEvent('sparesetu:lang', { detail: { lang: next } }));
  };

  const toTop = () => {
    const reduced = !!(window.matchMedia && window.matchMedia(REDUCED_QUERY).matches);
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  };

  return (
    <footer ref={rootRef} className="sv10-footer" id="sv10-footer" lang={lang} data-lang={lang}>
      <div className="sv10-gears" aria-hidden="true">
          <svg className="sv10-gears-svg" viewBox="0 0 1200 200" preserveAspectRatio="xMidYMax slice">
            <defs>
              <radialGradient id="sv10-clay" cx="32%" cy="26%" r="78%">
                <stop offset="0%" stopColor="#6e40bf"/>
                <stop offset="38%" stopColor="#d4c7ec"/>
                <stop offset="100%" stopColor="#ebe5f6"/>
              </radialGradient>
              <radialGradient id="sv10-clay-face" cx="35%" cy="28%" r="70%">
                <stop offset="0%" stopColor="#4d2c85" stopOpacity="0.9"/>
                <stop offset="100%" stopColor="#e9e2f5" stopOpacity="0.2"/>
              </radialGradient>
              <radialGradient id="sv10-clay-hub" cx="35%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#39117d"/>
                <stop offset="45%" stopColor="#6d28d9"/>
                <stop offset="100%" stopColor="#dacbf3"/>
              </radialGradient>
              <radialGradient id="sv10-clay-brg" cx="35%" cy="28%" r="80%">
                <stop offset="0%" stopColor="#6e40bf"/>
                <stop offset="55%" stopColor="#d8cbee"/>
                <stop offset="100%" stopColor="#ede7f7"/>
              </radialGradient>
              <radialGradient id="sv10-clay-ball" cx="34%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#a78bfa"/>
                <stop offset="40%" stopColor="#a78bfa"/>
                <stop offset="100%" stopColor="#d7c8f2"/>
              </radialGradient>
              <filter id="sv10-clay-drop" x="-30%" y="-30%" width="160%" height="160%">
                <feDropShadow dx="0" dy="7" stdDeviation="6" floodColor="#faf8ff" floodOpacity="0.75"/>
              </filter>
            </defs>
            <g className="sv10-gear g1" data-dir="1" data-speed="1" transform="translate(110 112)">
              <g className="sv10-rot">
                <path className="sv10-gear-body" d="M64.0 0.0L77.5 8.7L76.0 17.4L60.4 21.1L57.7 27.8L66.0 41.5L61.0 48.6L45.3 45.3L39.9 50.0L41.5 66.0L33.8 70.3L21.1 60.4L14.2 62.4L8.7 77.5L0.0 78.0L-7.2 63.6L-14.2 62.4L-25.8 73.6L-33.8 70.3L-34.1 54.2L-39.9 50.0L-55.2 55.2L-61.0 48.6L-54.2 34.1L-57.7 27.8L-73.6 25.8L-76.0 17.4L-63.6 7.2L-64.0 0.0L-77.5 -8.7L-76.0 -17.4L-60.4 -21.1L-57.7 -27.8L-66.0 -41.5L-61.0 -48.6L-45.3 -45.3L-39.9 -50.0L-41.5 -66.0L-33.8 -70.3L-21.1 -60.4L-14.2 -62.4L-8.7 -77.5L-0.0 -78.0L7.2 -63.6L14.2 -62.4L25.8 -73.6L33.8 -70.3L34.1 -54.2L39.9 -50.0L55.2 -55.2L61.0 -48.6L54.2 -34.1L57.7 -27.8L73.6 -25.8L76.0 -17.4L63.6 -7.2Z"/>
                <circle className="sv10-gear-face" r="56.2"/>
                <rect x="-7.0" y="-48.4" width="14.0" height="48.4" rx="7.0" transform="rotate(0)" className="sv10-spoke"/>
                <rect x="-7.0" y="-48.4" width="14.0" height="48.4" rx="7.0" transform="rotate(60)" className="sv10-spoke"/>
                <rect x="-7.0" y="-48.4" width="14.0" height="48.4" rx="7.0" transform="rotate(120)" className="sv10-spoke"/>
                <rect x="-7.0" y="-48.4" width="14.0" height="48.4" rx="7.0" transform="rotate(180)" className="sv10-spoke"/>
                <rect x="-7.0" y="-48.4" width="14.0" height="48.4" rx="7.0" transform="rotate(240)" className="sv10-spoke"/>
                <rect x="-7.0" y="-48.4" width="14.0" height="48.4" rx="7.0" transform="rotate(300)" className="sv10-spoke"/>
                <circle className="sv10-hub" r="22"/>
                <circle className="sv10-hub-hi" r="10" cy="-5.5"/>
              </g>
            </g>
            <g className="sv10-gear sv10-bearing" data-dir="-1" data-speed="1.2" transform="translate(212 126)">
              <g className="sv10-rot">
                <circle className="sv10-brg-outer" r="40"/>
                <circle className="sv10-brg-track" r="34.4"/>
                <circle className="sv10-ball" cx="31.0" cy="0.0" r="5.6"/>
                <circle className="sv10-ball" cx="21.9" cy="21.9" r="5.6"/>
                <circle className="sv10-ball" cx="0.0" cy="31.0" r="5.6"/>
                <circle className="sv10-ball" cx="-21.9" cy="21.9" r="5.6"/>
                <circle className="sv10-ball" cx="-31.0" cy="0.0" r="5.6"/>
                <circle className="sv10-ball" cx="-21.9" cy="-21.9" r="5.6"/>
                <circle className="sv10-ball" cx="-0.0" cy="-31.0" r="5.6"/>
                <circle className="sv10-ball" cx="21.9" cy="-21.9" r="5.6"/>
                <circle className="sv10-brg-inner" r="22.0"/>
                <circle className="sv10-brg-bore" r="12.1"/>
              </g>
            </g>
            <g className="sv10-gear g2" data-dir="-1" data-speed="1.4" transform="translate(292 128)">
              <g className="sv10-rot">
                <path className="sv10-gear-body" d="M44.0 0.0L53.3 8.4L51.4 16.7L39.2 20.0L35.6 25.9L38.2 38.2L31.7 43.7L20.0 39.2L13.6 41.8L8.4 53.3L0.0 54.0L-6.9 43.5L-13.6 41.8L-24.5 48.1L-31.7 43.7L-31.1 31.1L-35.6 25.9L-48.1 24.5L-51.4 16.7L-43.5 6.9L-44.0 0.0L-53.3 -8.4L-51.4 -16.7L-39.2 -20.0L-35.6 -25.9L-38.2 -38.2L-31.7 -43.7L-20.0 -39.2L-13.6 -41.8L-8.4 -53.3L-0.0 -54.0L6.9 -43.5L13.6 -41.8L24.5 -48.1L31.7 -43.7L31.1 -31.1L35.6 -25.9L48.1 -24.5L51.4 -16.7L43.5 -6.9Z"/>
                <circle className="sv10-gear-face" r="38.9"/>
                <rect x="-4.9" y="-33.5" width="9.7" height="33.5" rx="4.9" transform="rotate(0)" className="sv10-spoke"/>
                <rect x="-4.9" y="-33.5" width="9.7" height="33.5" rx="4.9" transform="rotate(60)" className="sv10-spoke"/>
                <rect x="-4.9" y="-33.5" width="9.7" height="33.5" rx="4.9" transform="rotate(120)" className="sv10-spoke"/>
                <rect x="-4.9" y="-33.5" width="9.7" height="33.5" rx="4.9" transform="rotate(180)" className="sv10-spoke"/>
                <rect x="-4.9" y="-33.5" width="9.7" height="33.5" rx="4.9" transform="rotate(240)" className="sv10-spoke"/>
                <rect x="-4.9" y="-33.5" width="9.7" height="33.5" rx="4.9" transform="rotate(300)" className="sv10-spoke"/>
                <circle className="sv10-hub" r="15"/>
                <circle className="sv10-hub-hi" r="7" cy="-3.8"/>
              </g>
            </g>
            <g className="sv10-gear sv10-bearing" data-dir="1" data-speed="1.6" transform="translate(372 104)">
              <g className="sv10-rot">
                <circle className="sv10-brg-outer" r="28"/>
                <circle className="sv10-brg-track" r="24.1"/>
                <circle className="sv10-ball" cx="21.7" cy="0.0" r="3.9"/>
                <circle className="sv10-ball" cx="15.3" cy="15.3" r="3.9"/>
                <circle className="sv10-ball" cx="0.0" cy="21.7" r="3.9"/>
                <circle className="sv10-ball" cx="-15.3" cy="15.3" r="3.9"/>
                <circle className="sv10-ball" cx="-21.7" cy="0.0" r="3.9"/>
                <circle className="sv10-ball" cx="-15.3" cy="-15.3" r="3.9"/>
                <circle className="sv10-ball" cx="-0.0" cy="-21.7" r="3.9"/>
                <circle className="sv10-ball" cx="15.3" cy="-15.3" r="3.9"/>
                <circle className="sv10-brg-inner" r="15.4"/>
                <circle className="sv10-brg-bore" r="8.5"/>
              </g>
            </g>
            <g className="sv10-gear g3" data-dir="1" data-speed="0.6" transform="translate(520 100)">
              <g className="sv10-rot">
                <path className="sv10-gear-body" d="M78.0 0.0L91.6 8.0L90.6 16.0L75.3 20.2L73.3 26.7L83.4 38.9L79.7 46.0L63.9 44.7L59.8 50.1L65.1 65.1L59.1 70.5L44.7 63.9L39.0 67.5L38.9 83.4L31.5 86.5L20.2 75.3L13.5 76.8L8.0 91.6L0.0 92.0L-6.8 77.7L-13.5 76.8L-23.8 88.9L-31.5 86.5L-33.0 70.7L-39.0 67.5L-52.8 75.4L-59.1 70.5L-55.2 55.2L-59.8 50.1L-75.4 52.8L-79.7 46.0L-70.7 33.0L-73.3 26.7L-88.9 23.8L-90.6 16.0L-77.7 6.8L-78.0 0.0L-91.6 -8.0L-90.6 -16.0L-75.3 -20.2L-73.3 -26.7L-83.4 -38.9L-79.7 -46.0L-63.9 -44.7L-59.8 -50.1L-65.1 -65.1L-59.1 -70.5L-44.7 -63.9L-39.0 -67.5L-38.9 -83.4L-31.5 -86.5L-20.2 -75.3L-13.5 -76.8L-8.0 -91.6L-0.0 -92.0L6.8 -77.7L13.5 -76.8L23.8 -88.9L31.5 -86.5L33.0 -70.7L39.0 -67.5L52.8 -75.4L59.1 -70.5L55.2 -55.2L59.8 -50.1L75.4 -52.8L79.7 -46.0L70.7 -33.0L73.3 -26.7L88.9 -23.8L90.6 -16.0L77.7 -6.8Z"/>
                <circle className="sv10-gear-face" r="66.2"/>
                <rect x="-8.3" y="-57.0" width="16.6" height="57.0" rx="8.3" transform="rotate(0)" className="sv10-spoke"/>
                <rect x="-8.3" y="-57.0" width="16.6" height="57.0" rx="8.3" transform="rotate(60)" className="sv10-spoke"/>
                <rect x="-8.3" y="-57.0" width="16.6" height="57.0" rx="8.3" transform="rotate(120)" className="sv10-spoke"/>
                <rect x="-8.3" y="-57.0" width="16.6" height="57.0" rx="8.3" transform="rotate(180)" className="sv10-spoke"/>
                <rect x="-8.3" y="-57.0" width="16.6" height="57.0" rx="8.3" transform="rotate(240)" className="sv10-spoke"/>
                <rect x="-8.3" y="-57.0" width="16.6" height="57.0" rx="8.3" transform="rotate(300)" className="sv10-spoke"/>
                <circle className="sv10-hub" r="26"/>
                <circle className="sv10-hub-hi" r="12" cy="-6.5"/>
              </g>
            </g>
            <g className="sv10-gear sv10-bearing" data-dir="-1" data-speed="0.9" transform="translate(652 126)">
              <g className="sv10-rot">
                <circle className="sv10-brg-outer" r="46"/>
                <circle className="sv10-brg-track" r="39.6"/>
                <circle className="sv10-ball" cx="35.6" cy="0.0" r="6.4"/>
                <circle className="sv10-ball" cx="25.2" cy="25.2" r="6.4"/>
                <circle className="sv10-ball" cx="0.0" cy="35.6" r="6.4"/>
                <circle className="sv10-ball" cx="-25.2" cy="25.2" r="6.4"/>
                <circle className="sv10-ball" cx="-35.6" cy="0.0" r="6.4"/>
                <circle className="sv10-ball" cx="-25.2" cy="-25.2" r="6.4"/>
                <circle className="sv10-ball" cx="-0.0" cy="-35.6" r="6.4"/>
                <circle className="sv10-ball" cx="25.2" cy="-25.2" r="6.4"/>
                <circle className="sv10-brg-inner" r="25.3"/>
                <circle className="sv10-brg-bore" r="13.9"/>
              </g>
            </g>
            <g className="sv10-gear g4" data-dir="1" data-speed="1.1" transform="translate(764 112)">
              <g className="sv10-rot">
                <path className="sv10-gear-body" d="M50.0 0.0L59.5 7.8L58.0 15.5L46.2 19.1L43.3 25.0L47.6 36.5L42.4 42.4L30.4 39.7L25.0 43.3L23.0 55.4L15.5 58.0L6.5 49.6L0.0 50.0L-7.8 59.5L-15.5 58.0L-19.1 46.2L-25.0 43.3L-36.5 47.6L-42.4 42.4L-39.7 30.4L-43.3 25.0L-55.4 23.0L-58.0 15.5L-49.6 6.5L-50.0 0.0L-59.5 -7.8L-58.0 -15.5L-46.2 -19.1L-43.3 -25.0L-47.6 -36.5L-42.4 -42.4L-30.4 -39.7L-25.0 -43.3L-23.0 -55.4L-15.5 -58.0L-6.5 -49.6L-0.0 -50.0L7.8 -59.5L15.5 -58.0L19.1 -46.2L25.0 -43.3L36.5 -47.6L42.4 -42.4L39.7 -30.4L43.3 -25.0L55.4 -23.0L58.0 -15.5L49.6 -6.5Z"/>
                <circle className="sv10-gear-face" r="43.2"/>
                <rect x="-5.4" y="-37.2" width="10.8" height="37.2" rx="5.4" transform="rotate(0)" className="sv10-spoke"/>
                <rect x="-5.4" y="-37.2" width="10.8" height="37.2" rx="5.4" transform="rotate(60)" className="sv10-spoke"/>
                <rect x="-5.4" y="-37.2" width="10.8" height="37.2" rx="5.4" transform="rotate(120)" className="sv10-spoke"/>
                <rect x="-5.4" y="-37.2" width="10.8" height="37.2" rx="5.4" transform="rotate(180)" className="sv10-spoke"/>
                <rect x="-5.4" y="-37.2" width="10.8" height="37.2" rx="5.4" transform="rotate(240)" className="sv10-spoke"/>
                <rect x="-5.4" y="-37.2" width="10.8" height="37.2" rx="5.4" transform="rotate(300)" className="sv10-spoke"/>
                <circle className="sv10-hub" r="17"/>
                <circle className="sv10-hub-hi" r="8" cy="-4.3"/>
              </g>
            </g>
            <g className="sv10-gear g5" data-dir="-1" data-speed="1.8" transform="translate(856 134)">
              <g className="sv10-rot">
                <path className="sv10-gear-body" d="M31.0 0.0L39.4 6.9L37.6 13.7L26.8 15.5L23.7 19.9L25.7 30.6L20.0 34.6L10.6 29.1L5.4 30.5L0.0 40.0L-6.9 39.4L-10.6 29.1L-15.5 26.8L-25.7 30.6L-30.6 25.7L-26.8 15.5L-29.1 10.6L-39.4 6.9L-40.0 0.0L-30.5 -5.4L-29.1 -10.6L-34.6 -20.0L-30.6 -25.7L-19.9 -23.7L-15.5 -26.8L-13.7 -37.6L-6.9 -39.4L-0.0 -31.0L5.4 -30.5L13.7 -37.6L20.0 -34.6L19.9 -23.7L23.7 -19.9L34.6 -20.0L37.6 -13.7L30.5 -5.4Z"/>
                <circle className="sv10-gear-face" r="28.8"/>
                <rect x="-3.6" y="-24.8" width="7.2" height="24.8" rx="3.6" transform="rotate(0)" className="sv10-spoke"/>
                <rect x="-3.6" y="-24.8" width="7.2" height="24.8" rx="3.6" transform="rotate(60)" className="sv10-spoke"/>
                <rect x="-3.6" y="-24.8" width="7.2" height="24.8" rx="3.6" transform="rotate(120)" className="sv10-spoke"/>
                <rect x="-3.6" y="-24.8" width="7.2" height="24.8" rx="3.6" transform="rotate(180)" className="sv10-spoke"/>
                <rect x="-3.6" y="-24.8" width="7.2" height="24.8" rx="3.6" transform="rotate(240)" className="sv10-spoke"/>
                <rect x="-3.6" y="-24.8" width="7.2" height="24.8" rx="3.6" transform="rotate(300)" className="sv10-spoke"/>
                <circle className="sv10-hub" r="11"/>
                <circle className="sv10-hub-hi" r="5" cy="-2.8"/>
              </g>
            </g>
            <g className="sv10-gear sv10-bearing" data-dir="1" data-speed="1.4" transform="translate(944 108)">
              <g className="sv10-rot">
                <circle className="sv10-brg-outer" r="34"/>
                <circle className="sv10-brg-track" r="29.2"/>
                <circle className="sv10-ball" cx="26.4" cy="0.0" r="4.8"/>
                <circle className="sv10-ball" cx="18.6" cy="18.6" r="4.8"/>
                <circle className="sv10-ball" cx="0.0" cy="26.4" r="4.8"/>
                <circle className="sv10-ball" cx="-18.6" cy="18.6" r="4.8"/>
                <circle className="sv10-ball" cx="-26.4" cy="0.0" r="4.8"/>
                <circle className="sv10-ball" cx="-18.6" cy="-18.6" r="4.8"/>
                <circle className="sv10-ball" cx="-0.0" cy="-26.4" r="4.8"/>
                <circle className="sv10-ball" cx="18.6" cy="-18.6" r="4.8"/>
                <circle className="sv10-brg-inner" r="18.7"/>
                <circle className="sv10-brg-bore" r="10.3"/>
              </g>
            </g>
            <g className="sv10-gear g6" data-dir="1" data-speed="0.7" transform="translate(1062 98)">
              <g className="sv10-rot">
                <path className="sv10-gear-body" d="M70.0 0.0L83.6 8.2L82.4 16.4L67.0 20.3L64.7 26.8L74.1 39.6L69.8 46.7L54.1 44.4L49.5 49.5L53.3 64.9L46.7 69.8L33.0 61.7L26.8 64.7L24.4 80.4L16.4 82.4L6.9 69.7L0.0 70.0L-8.2 83.6L-16.4 82.4L-20.3 67.0L-26.8 64.7L-39.6 74.1L-46.7 69.8L-44.4 54.1L-49.5 49.5L-64.9 53.3L-69.8 46.7L-61.7 33.0L-64.7 26.8L-80.4 24.4L-82.4 16.4L-69.7 6.9L-70.0 0.0L-83.6 -8.2L-82.4 -16.4L-67.0 -20.3L-64.7 -26.8L-74.1 -39.6L-69.8 -46.7L-54.1 -44.4L-49.5 -49.5L-53.3 -64.9L-46.7 -69.8L-33.0 -61.7L-26.8 -64.7L-24.4 -80.4L-16.4 -82.4L-6.9 -69.7L-0.0 -70.0L8.2 -83.6L16.4 -82.4L20.3 -67.0L26.8 -64.7L39.6 -74.1L46.7 -69.8L44.4 -54.1L49.5 -49.5L64.9 -53.3L69.8 -46.7L61.7 -33.0L64.7 -26.8L80.4 -24.4L82.4 -16.4L69.7 -6.9Z"/>
                <circle className="sv10-gear-face" r="60.5"/>
                <rect x="-7.6" y="-52.1" width="15.1" height="52.1" rx="7.6" transform="rotate(0)" className="sv10-spoke"/>
                <rect x="-7.6" y="-52.1" width="15.1" height="52.1" rx="7.6" transform="rotate(60)" className="sv10-spoke"/>
                <rect x="-7.6" y="-52.1" width="15.1" height="52.1" rx="7.6" transform="rotate(120)" className="sv10-spoke"/>
                <rect x="-7.6" y="-52.1" width="15.1" height="52.1" rx="7.6" transform="rotate(180)" className="sv10-spoke"/>
                <rect x="-7.6" y="-52.1" width="15.1" height="52.1" rx="7.6" transform="rotate(240)" className="sv10-spoke"/>
                <rect x="-7.6" y="-52.1" width="15.1" height="52.1" rx="7.6" transform="rotate(300)" className="sv10-spoke"/>
                <circle className="sv10-hub" r="24"/>
                <circle className="sv10-hub-hi" r="11" cy="-6.0"/>
              </g>
            </g>
            <g className="sv10-gear sv10-bearing" data-dir="-1" data-speed="2" transform="translate(1162 132)">
              <g className="sv10-rot">
                <circle className="sv10-brg-outer" r="22"/>
                <circle className="sv10-brg-track" r="18.9"/>
                <circle className="sv10-ball" cx="17.1" cy="0.0" r="3.1"/>
                <circle className="sv10-ball" cx="12.1" cy="12.1" r="3.1"/>
                <circle className="sv10-ball" cx="0.0" cy="17.1" r="3.1"/>
                <circle className="sv10-ball" cx="-12.1" cy="12.1" r="3.1"/>
                <circle className="sv10-ball" cx="-17.1" cy="0.0" r="3.1"/>
                <circle className="sv10-ball" cx="-12.1" cy="-12.1" r="3.1"/>
                <circle className="sv10-ball" cx="-0.0" cy="-17.1" r="3.1"/>
                <circle className="sv10-ball" cx="12.1" cy="-12.1" r="3.1"/>
                <circle className="sv10-brg-inner" r="12.1"/>
                <circle className="sv10-brg-bore" r="6.7"/>
              </g>
            </g>
          </svg>
        </div>

      <div className="sv10-inner">
        <section className="sv10-brand" aria-label="SpareSetu">
          <h2 className="sv10-title" id="sv10-title">SpareSetu</h2>
          <p className="sv10-tagline">{t.tagline}</p>
        </section>

        <nav className="sv10-nav" aria-label="Footer">
          <h3 className="sv10-heading">{t.linksHeading}</h3>
          <ul className="sv10-links">
            <li><Link to="/factory">{t.factory}</Link></li>
            <li><Link to="/supplier">{t.supplier}</Link></li>
            <li><Link to="/ops">{t.ops}</Link></li>
            <li><Link to="/map">{t.map}</Link></li>
          </ul>
        </nav>

        <section className="sv10-contact" aria-labelledby="sv10-contact-h">
          <h3 className="sv10-heading" id="sv10-contact-h">{t.contactHeading}</h3>
          <p className="sv10-placeholder">{t.contactPending}</p>
          <p className="sv10-placeholder"><span>{t.phoneLabel}</span>: <span className="sv10-mask">{t.notSet}</span></p>
          <p className="sv10-placeholder"><span>{t.emailLabel}</span>: <span className="sv10-mask">{t.notSet}</span></p>
        </section>

        <div className="sv10-controls">
          <div className="sv10-lang" role="group" aria-labelledby="sv10-lang-h">
            <span className="sv10-heading sv10-heading-inline" id="sv10-lang-h">{t.langHeading}</span>
            <button
              type="button"
              className="sv10-lang-btn"
              aria-pressed={lang === 'en' ? 'true' : 'false'}
              lang="en"
              onClick={() => chooseLang('en')}
            >English</button>
            <button
              type="button"
              className="sv10-lang-btn"
              aria-pressed={lang === 'hi' ? 'true' : 'false'}
              lang="hi"
              onClick={() => chooseLang('hi')}
            >हिन्दी</button>
          </div>
          <button type="button" className="sv10-totop" onClick={toTop}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 5l-7 7h4v7h6v-7h4z" fill="currentColor" /></svg>
            <span>{t.toTop}</span>
          </button>
        </div>
      </div>

      <p className="sv10-copy">
        <span>© SpareSetu</span>
        <span className="sv10-copy-note">{t.copyNote}</span>
      </p>
    </footer>
  );
}
