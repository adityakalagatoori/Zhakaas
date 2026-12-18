// SpareSetu v10 footer behaviour (ES module, no dependencies).
// - Gears and bearings rotate in step with window scroll offset (no timers).
// - Reduced motion: gears stay still and no scroll listener is attached.
// - Language toggle (English / Hindi labels), remembered in localStorage.
// - Back-to-top button.
// Dispatches `sparesetu:lang` on document with detail { lang } when the language changes.

const FOOTER_ID = 'sv10-footer';
const LANG_KEY = 'sparesetu.lang';
// Degrees of gear rotation per CSS pixel scrolled (base speed 1).
const DEG_PER_PX = 0.12;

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

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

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
    /* storage may be blocked; toggle still works for this page */
  }
}

/** Apply a language to every [data-i18n] node inside the footer. */
export function setFooterLang(root, lang) {
  const dict = STRINGS[lang] || STRINGS.en;
  const use = STRINGS[lang] ? lang : 'en';
  root.setAttribute('lang', use);
  root.dataset.lang = use;
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key in dict) el.textContent = dict[key];
  });
  root.querySelectorAll('[data-lang-option]').forEach((btn) => {
    const on = btn.getAttribute('data-lang-option') === use;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  return use;
}

/** Rotate every gear by scroll offset. Pass 0 to freeze (reduced motion). */
function applyRotation(root, scrollY) {
  const gears = root.querySelectorAll('.sv10-gear');
  gears.forEach((g) => {
    const dir = Number(g.getAttribute('data-dir')) || 1;
    const speed = Number(g.getAttribute('data-speed')) || 1;
    const rot = g.querySelector('.sv10-rot');
    if (!rot) return;
    const deg = (scrollY * DEG_PER_PX * speed * dir) % 360;
    rot.style.transform = `rotate(${deg.toFixed(2)}deg)`;
  });
}

/**
 * Mount the footer behaviour. Safe to call more than once; each footer is wired once.
 * @param {ParentNode} [scope=document] element that contains #sv10-footer
 * @returns {{ destroy: () => void } | null}
 */
export function initSv10Footer(scope = document) {
  const root = scope.querySelector ? (scope.id === FOOTER_ID ? scope : scope.querySelector(`#${FOOTER_ID}`)) : null;
  if (!root || root.dataset.sv10Init === '1') return null;
  root.dataset.sv10Init = '1';

  const controller = new AbortController();
  const { signal } = controller;
  let frame = 0;
  let reduced = prefersReducedMotion();

  const onScroll = () => {
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      applyRotation(root, window.scrollY || window.pageYOffset || 0);
    });
  };

  const setMotion = (isReduced) => {
    reduced = isReduced;
    window.removeEventListener('scroll', onScroll);
    if (reduced) {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      applyRotation(root, 0);
    } else {
      window.addEventListener('scroll', onScroll, { passive: true, signal });
      applyRotation(root, window.scrollY || 0);
    }
  };

  // Language: saved choice, else document language, else English.
  const initial = readSavedLang() || (document.documentElement.lang || '').slice(0, 2).toLowerCase() || 'en';
  setFooterLang(root, initial === 'hi' ? 'hi' : 'en');

  root.querySelectorAll('[data-lang-option]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const lang = btn.getAttribute('data-lang-option') === 'hi' ? 'hi' : 'en';
      const applied = setFooterLang(root, lang);
      saveLang(applied);
      document.dispatchEvent(new CustomEvent('sparesetu:lang', { detail: { lang: applied } }));
    }, { signal });
  });

  const top = root.querySelector('[data-action="top"]');
  if (top) {
    top.addEventListener('click', () => {
      const instant = reduced || prefersReducedMotion();
      window.scrollTo({ top: 0, behavior: instant ? 'auto' : 'smooth' });
    }, { signal });
  }

  const mq = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  const onMotionChange = (e) => setMotion(e.matches);
  if (mq) {
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMotionChange, { signal });
    else if (typeof mq.addListener === 'function') mq.addListener(onMotionChange);
  }

  setMotion(reduced);

  return {
    destroy() {
      if (frame) window.cancelAnimationFrame(frame);
      controller.abort();
      root.dataset.sv10Init = '0';
    },
  };
}

// Auto-mount when the page already has the footer in the DOM.
if (typeof document !== 'undefined') {
  const boot = () => initSv10Footer(document);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
