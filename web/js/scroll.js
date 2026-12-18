/* ==========================================================================
   SpareSetu scroll motion layer. Owner: D9. Vanilla JS, no libraries.

   Exposes window.SpareSetuScroll.initScroll(root = document).
   Safe to call many times (for example after the router renders a view):
   each element is wired once. Every DOM read is guarded.

   Hooks:
     [data-reveal="up|left|right|scale"] [data-delay="ms"]  fade and slide in once
     [data-reveal-stagger]                                  children reveal in sequence
     [data-parallax="0.2"]                                  transform-only parallax
     [data-pin-story][data-pin-steps="4"] .pin-stage .pin-step
                                                            pinned scroll story; dispatches
                                                            CustomEvent 'scrollstory' on the
                                                            section, detail {progress, step}
     [data-count-to="1234"] [data-suffix="+"] [data-prefix] [data-decimals]
                                                            count-up, Indian digit grouping
     .tilt                                                  pointer tilt, max 6 degrees

   Do not put .tilt and [data-parallax] on the same element (both use transform).
   ========================================================================== */
(function (win, doc) {
  'use strict';

  var TILT_MAX_DEG = 6;
  var COUNT_MS = 1200;
  var STAGGER_STEP_MS = 80;
  var STAGGER_CAP = 10;

  var HAS_IO = typeof win.IntersectionObserver === 'function';
  var HAS_RAF = typeof win.requestAnimationFrame === 'function';

  function raf(cb) {
    return HAS_RAF ? win.requestAnimationFrame(cb) : win.setTimeout(cb, 16);
  }

  function matchesQuery(q) {
    try {
      return !!(win.matchMedia && win.matchMedia(q).matches);
    } catch (e) {
      return false;
    }
  }

  function reducedMotion() {
    return matchesQuery('(prefers-reduced-motion: reduce)');
  }

  function canTilt() {
    return !isStatic() && matchesQuery('(hover: hover) and (pointer: fine)');
  }

  // Slow or data-saver connection, same rule as motion.js and hospital3d/engine.js.
  function slowNet() {
    if (win.SS_NET) return !!win.SS_NET.slow;
    var c = navigator.connection;
    return !!(c && (/^(slow-2g|2g|3g)$/.test(c.effectiveType || '') || c.saveData));
  }

  // Static mode: reduced motion or slow network. Everything shows in its final state.
  function isStatic() {
    return reducedMotion() || slowNet();
  }

  function gsapReady() {
    return !!(win.gsap && win.ScrollTrigger && !isStatic());
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function scrollY() {
    var y = win.pageYOffset;
    if (typeof y !== 'number') {
      y = doc.documentElement ? doc.documentElement.scrollTop : 0;
    }
    return y || 0;
  }

  function viewportHeight() {
    return win.innerHeight || (doc.documentElement ? doc.documentElement.clientHeight : 0) || 0;
  }

  // Query helper: matches inside root, plus root itself when it matches.
  function all(root, selector) {
    var out = [];
    if (!root || typeof root.querySelectorAll !== 'function') return out;
    if (typeof root.matches === 'function' && root.matches(selector)) out.push(root);
    var list = root.querySelectorAll(selector);
    for (var i = 0; i < list.length; i++) out.push(list[i]);
    return out;
  }

  // Per-element bookkeeping so each feature binds once.
  function mark(el, key) {
    if (!el) return false;
    if (!el.__ss) el.__ss = {};
    if (el.__ss[key]) return false;
    el.__ss[key] = true;
    return true;
  }

  var state = {
    progressEl: null,
    revealIO: null,
    countIO: null,
    parallax: [],
    stories: [],
    ticking: false,
    globalBound: false
  };

  /* ---------- Indian digit grouping: 1234567 -> 12,34,567 ---------- */
  function formatIndian(value, decimals) {
    var n = Number(value);
    if (!isFinite(n)) return '0';
    var neg = n < 0;
    n = Math.abs(n);
    var d = decimals > 0 ? decimals : 0;
    var fixed = d > 0 ? n.toFixed(d) : String(Math.round(n));
    var parts = fixed.split('.');
    var intPart = parts[0];
    var grouped;
    if (intPart.length <= 3) {
      grouped = intPart;
    } else {
      var last = intPart.slice(-3);
      var head = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
      grouped = head + ',' + last;
    }
    var out = parts.length > 1 ? grouped + '.' + parts[1] : grouped;
    return (neg && Number(fixed) !== 0 ? '-' : '') + out;
  }

  /* ---------- Progress bar ---------- */
  function ensureProgress() {
    if (state.progressEl && state.progressEl.isConnected) return;
    var el = doc.querySelector('#scroll-progress, .scroll-progress');
    if (!el && doc.body) {
      el = doc.createElement('div');
      el.className = 'scroll-progress';
      el.id = 'scroll-progress';
      el.setAttribute('aria-hidden', 'true');
      doc.body.insertBefore(el, doc.body.firstChild);
    }
    state.progressEl = el || null;
  }

  function updateProgress() {
    var el = state.progressEl;
    if (!el) return;
    var root = doc.documentElement;
    var max = (root ? root.scrollHeight : 0) - viewportHeight();
    var p = max > 0 ? clamp(scrollY() / max, 0, 1) : 0;
    el.style.width = (p * 100).toFixed(2) + '%';
  }

  /* ---------- Reveal and stagger ---------- */
  function ensureRevealObserver() {
    if (state.revealIO || !HAS_IO) return;
    state.revealIO = new win.IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-revealed');
        state.revealIO.unobserve(entry.target);
      }
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
  }

  function setupStagger(scope) {
    var parents = all(scope, '[data-reveal-stagger]');
    for (var p = 0; p < parents.length; p++) {
      var parent = parents[p];
      if (!mark(parent, 'stagger')) continue;
      var kids = parent.children || [];
      for (var i = 0; i < kids.length; i++) {
        var kid = kids[i];
        if (!kid.hasAttribute('data-reveal')) kid.setAttribute('data-reveal', 'up');
        if (!kid.hasAttribute('data-delay')) {
          kid.style.setProperty('--reveal-delay', Math.min(i, STAGGER_CAP) * STAGGER_STEP_MS + 'ms');
        }
      }
    }
  }

  function setupReveal(scope) {
    var els = all(scope, '[data-reveal]');
    var fresh = [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!mark(el, 'reveal')) continue;
      var delay = parseInt(el.getAttribute('data-delay'), 10);
      if (isFinite(delay) && delay >= 0) {
        el.style.setProperty('--reveal-delay', delay + 'ms');
      }
      fresh.push(el);
    }
    if (!fresh.length) return;

    // Reduced motion or no IntersectionObserver: show content immediately.
    if (!HAS_IO || isStatic()) {
      for (var j = 0; j < fresh.length; j++) fresh[j].classList.add('is-revealed');
      return;
    }
    ensureRevealObserver();
    for (var k = 0; k < fresh.length; k++) state.revealIO.observe(fresh[k]);
  }

  /* ---------- Parallax ---------- */
  function setupParallax(scope) {
    if (isStatic()) return;
    var els = all(scope, '[data-parallax]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!mark(el, 'parallax')) continue;
      var f = parseFloat(el.getAttribute('data-parallax'));
      if (!isFinite(f)) f = 0.2;
      el.classList.add('parallax');
      state.parallax.push({ el: el, factor: clamp(f, -1, 1) });
    }
  }

  function updateParallax() {
    if (!state.parallax.length) return;
    var vh = viewportHeight();
    var half = vh / 2;
    var writes = [];
    for (var i = 0; i < state.parallax.length; i++) {
      var item = state.parallax[i];
      if (!item.el || !item.el.isConnected) continue;
      var rect = item.el.getBoundingClientRect();
      // Skip far off-screen elements; they are recomputed when they return.
      if (rect.bottom < -vh || rect.top > 2 * vh) continue;
      var centre = rect.top + rect.height / 2 - half;
      writes.push([item.el, -centre * item.factor]);
    }
    for (var w = 0; w < writes.length; w++) {
      writes[w][0].style.transform = 'translate3d(0,' + writes[w][1].toFixed(2) + 'px,0)';
    }
  }

  /* ---------- Pinned scroll story ---------- */
  // Scenes registered with bindScene(section, scene) get scene.setProgress(p), p in 0..1.
  function driveScenes(el, progress) {
    var list = el.__ssScenes;
    if (!list) return;
    for (var i = 0; i < list.length; i++) {
      var sc = list[i];
      if (sc && typeof sc.setProgress === 'function') {
        try { sc.setProgress(progress); } catch (e) { /* a broken scene must not stop the page */ }
      }
    }
  }

  function setupStories(scope) {
    var secs = all(scope, '[data-pin-story]');
    for (var i = 0; i < secs.length; i++) {
      var sec = secs[i];
      if (!mark(sec, 'story')) continue;
      var n = parseInt(sec.getAttribute('data-pin-steps'), 10);
      if (!(n >= 1)) n = 3;
      n = Math.min(n, 12);
      sec.classList.add('pin-story');
      sec.style.setProperty('--pin-steps', String(n));
      var stepEls = sec.querySelectorAll('.pin-step');
      var story = {
        el: sec,
        steps: n,
        items: Array.prototype.slice.call(stepEls),
        last: -1,
        progress: 0,
        st: null
      };
      state.stories.push(story);
      // Only switch to the pinned layout when motion is allowed.
      if (isStatic()) continue;
      sec.setAttribute('data-pin-ready', '');
      // Reference pattern: one ScrollTrigger scrub (0.8) over the tall track when GSAP is vendored.
      if (gsapReady()) {
        try {
          var ST = win.ScrollTrigger;
          if (win.gsap.registerPlugin) win.gsap.registerPlugin(ST);
          story.st = ST.create({
            trigger: sec,
            start: 'top top',
            end: 'bottom bottom',
            scrub: 0.8,
            onUpdate: function (self) { story.progress = self.progress; schedule(); }
          });
          story.progress = story.st.progress || 0;
        } catch (err) {
          story.st = null;
        }
      }
    }
  }

  function applyStep(story, step) {
    var items = story.items;
    for (var i = 0; i < items.length; i++) {
      var on = i === step;
      items[i].classList.toggle('is-active', on);
      items[i].classList.toggle('is-past', i < step);
    }
  }

  function updateStories() {
    if (!state.stories.length) return;
    var vh = viewportHeight();
    var reduced = isStatic();
    for (var i = 0; i < state.stories.length; i++) {
      var s = state.stories[i];
      var el = s.el;
      if (!el || !el.isConnected) continue;
      var progress;
      if (s.st) {
        progress = clamp(s.progress, 0, 1);
      } else {
        var rect = el.getBoundingClientRect();
        var range = Math.max(1, rect.height - vh);
        progress = clamp(-rect.top / range, 0, 1);
      }
      var step = Math.min(s.steps - 1, Math.floor(progress * s.steps));
      el.style.setProperty('--pin-progress', progress.toFixed(4));
      el.setAttribute('data-step', String(step));
      if (!reduced && step !== s.last && s.items.length) {
        applyStep(s, Math.min(step, s.items.length - 1));
      }
      s.last = step;
      driveScenes(el, progress);
      try {
        el.dispatchEvent(new CustomEvent('scrollstory', {
          detail: { progress: progress, step: step }
        }));
      } catch (e) {
        // Old browsers without the CustomEvent constructor: skip the event.
      }
    }
  }

  /* ---------- Counters ---------- */
  function renderCount(cfg, value) {
    cfg.el.textContent = cfg.prefix + formatIndian(value, cfg.decimals) + cfg.suffix;
  }

  function animateCount(cfg) {
    if (cfg.running || cfg.done) return;
    cfg.running = true;
    var start = null;
    function tick(ts) {
      var now = typeof ts === 'number' ? ts : Date.now();
      if (start === null) start = now;
      var t = clamp((now - start) / COUNT_MS, 0, 1);
      var eased = 1 - Math.pow(1 - t, 3); // ease-out cubic
      if (t < 1) {
        renderCount(cfg, cfg.target * eased);
        raf(tick);
      } else {
        renderCount(cfg, cfg.target);
        cfg.running = false;
        cfg.done = true;
      }
    }
    raf(tick);
  }

  function ensureCountObserver() {
    if (state.countIO || !HAS_IO) return;
    state.countIO = new win.IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry.isIntersecting) continue;
        var cfg = entry.target.__ssCount;
        state.countIO.unobserve(entry.target);
        if (cfg) animateCount(cfg);
      }
    }, { threshold: 0.3 });
  }

  function setupCounters(scope) {
    var els = all(scope, '[data-count-to]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!mark(el, 'count')) continue;
      var target = parseFloat(String(el.getAttribute('data-count-to')).replace(/,/g, ''));
      if (!isFinite(target)) continue;
      var dec = parseInt(el.getAttribute('data-decimals'), 10);
      var cfg = {
        el: el,
        target: target,
        decimals: isFinite(dec) && dec > 0 ? dec : 0,
        suffix: el.getAttribute('data-suffix') || '',
        prefix: el.getAttribute('data-prefix') || '',
        running: false,
        done: false
      };
      if (!HAS_IO || isStatic()) {
        renderCount(cfg, target);
        cfg.done = true;
        continue;
      }
      el.__ssCount = cfg;
      renderCount(cfg, 0);
      ensureCountObserver();
      state.countIO.observe(el);
    }
  }

  /* ---------- Tilt ---------- */
  function applyTilt(el) {
    var t = el.__ss && el.__ss.tiltTarget;
    if (!t) return;
    el.style.transform = 'perspective(800px) rotateX(' + t.rx.toFixed(2) +
      'deg) rotateY(' + t.ry.toFixed(2) + 'deg)';
  }

  function onTiltMove(e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (!canTilt()) return;
    var el = e.currentTarget;
    if (!el || !el.getBoundingClientRect) return;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var px = clamp((e.clientX - r.left) / r.width, 0, 1);
    var py = clamp((e.clientY - r.top) / r.height, 0, 1);
    el.__ss.tiltTarget = {
      rx: (0.5 - py) * 2 * TILT_MAX_DEG,
      ry: (px - 0.5) * 2 * TILT_MAX_DEG
    };
    el.classList.add('is-tilting');
    if (!el.__ss.tiltRaf) {
      el.__ss.tiltRaf = raf(function () {
        el.__ss.tiltRaf = 0;
        applyTilt(el);
      });
    }
  }

  function onTiltLeave(e) {
    var el = e.currentTarget;
    if (!el || !el.__ss) return;
    el.__ss.tiltTarget = null;
    el.classList.remove('is-tilting');
    el.style.transform = '';
  }

  function setupTilt(scope) {
    var els = all(scope, '.tilt');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!mark(el, 'tilt')) continue;
      el.addEventListener('pointermove', onTiltMove);
      el.addEventListener('pointerleave', onTiltLeave);
      el.addEventListener('pointercancel', onTiltLeave);
    }
  }

  /* ---------- Frame loop ---------- */
  function frame() {
    state.ticking = false;
    updateProgress();
    updateParallax();
    updateStories();
  }

  function schedule() {
    if (state.ticking) return;
    state.ticking = true;
    raf(frame);
  }

  function bindGlobal() {
    if (state.globalBound) return;
    state.globalBound = true;
    if (win.ScrollTrigger && win.ScrollTrigger.addEventListener) {
      // Scrubbed progress arrives via ScrollTrigger; re-render steps and scenes after it updates.
      win.ScrollTrigger.addEventListener('refresh', schedule);
    }
    win.addEventListener('scroll', schedule, { passive: true });
    win.addEventListener('resize', schedule);
    win.addEventListener('load', schedule);
  }

  /* ---------- Public entry point ---------- */
  function initScroll(root = doc) {
    try {
      if (doc.documentElement) doc.documentElement.classList.add('js-scroll');
      ensureProgress();
      bindGlobal();
      setupStagger(root);
      setupReveal(root);
      setupParallax(root);
      setupStories(root);
      setupCounters(root);
      setupTilt(root);
      schedule();
    } catch (err) {
      // Never break the page over motion. Show content as a fallback.
      if (win.console && win.console.warn) win.console.warn('SpareSetuScroll:', err);
      all(root, '[data-reveal]').forEach(function (el) { el.classList.add('is-revealed'); });
    }
    return api;
  }

  var api = {
    initScroll: initScroll,
    refresh: schedule,
    formatIndian: formatIndian,
    isStatic: isStatic,
    // Bind a 3D scene: its setProgress(p) is called with the pinned story progress (0..1).
    bindScene: function (sectionEl, scene) {
      if (!sectionEl || !scene) return;
      if (!sectionEl.__ssScenes) sectionEl.__ssScenes = [];
      sectionEl.__ssScenes.push(scene);
      schedule();
    }
  };

  win.SpareSetuScroll = api;

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', function () { initScroll(doc); });
  } else {
    initScroll(doc);
    doc.addEventListener('DOMContentLoaded', function () { initScroll(doc); });
  }
})(window, document);
