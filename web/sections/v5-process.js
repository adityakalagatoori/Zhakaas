/* ==========================================================================
   v5-process controller. Owner: visual agent v5. Vanilla JS, no libraries.

   Exposes window.V5Process = { init(root), initAll(scope) }.
   Each [.v5p-process] is wired once.

   Steps switch on the 'scrollstory' event that js/scroll.js dispatches on
   [data-pin-story]. The active step is the last .v5p-step whose top has passed
   the middle of the viewport. The event's detail.step is only a fallback when
   there is no layout yet. Setting is-active and is-past on steps, is-on on
   scenes, aria-current on dots, and --v5p-fill on the rail.

   Dot clicks scroll that step into view (instant under reduced motion).
   With no scroll.js the section stays in its static stacked layout.
   ========================================================================== */
(function (win, doc) {
  'use strict';

  var ROOT_SEL = '.v5p-process';
  var MARK = '__v5p';

  function toArray(list) {
    return Array.prototype.slice.call(list || []);
  }

  function viewportHeight() {
    return win.innerHeight || (doc.documentElement ? doc.documentElement.clientHeight : 0) || 0;
  }

  function reducedMotion() {
    try {
      return !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function createStory(root) {
    var steps = toArray(root.querySelectorAll('.v5p-step'));
    var scenes = toArray(root.querySelectorAll('.v5p-scene'));
    var dots = toArray(root.querySelectorAll('.v5p-dot'));
    var count = steps.length;
    var current = -1;

    function clampIndex(i) {
      var n = Number(i);
      if (!isFinite(n) || n < 0) return 0;
      return n >= count ? count - 1 : Math.floor(n);
    }

    // Last step whose top has crossed the viewport midline.
    function pick(hint) {
      var vh = viewportHeight();
      if (!count || !vh) return clampIndex(hint);
      var line = vh * 0.5;
      var best = 0;
      for (var i = 0; i < count; i++) {
        if (steps[i].getBoundingClientRect().top <= line) best = i;
      }
      return best;
    }

    function apply(index) {
      if (index === current || index < 0 || index >= count) return;
      current = index;

      root.style.setProperty('--v5p-fill', count > 1 ? String(index / (count - 1)) : '0');

      for (var i = 0; i < count; i++) {
        steps[i].classList.toggle('is-active', i === index);
        steps[i].classList.toggle('is-past', i < index);
      }
      for (var s = 0; s < scenes.length; s++) {
        scenes[s].classList.toggle('is-on', s === index);
        scenes[s].setAttribute('aria-hidden', s === index ? 'false' : 'true');
      }
      for (var d = 0; d < dots.length; d++) {
        dots[d].classList.toggle('is-done', d < index);
        if (d === index) dots[d].setAttribute('aria-current', 'step');
        else dots[d].removeAttribute('aria-current');
      }
    }

    function sync(ev) {
      var hint = ev && ev.detail ? ev.detail.step : undefined;
      apply(pick(hint));
    }

    function go(index) {
      var target = steps[index];
      if (!target) return;
      apply(index);
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({
          behavior: reducedMotion() ? 'auto' : 'smooth',
          block: 'center'
        });
      }
    }

    dots.forEach(function (dot, i) {
      dot.addEventListener('click', function () {
        go(i);
      });
    });

    return { sync: sync, go: go, current: function () { return current; } };
  }

  function bind(root) {
    if (!root || !root.querySelectorAll) return null;
    if (root[MARK]) return root[MARK];

    var story = createStory(root);
    root[MARK] = story;

    root.addEventListener('scrollstory', function (ev) {
      story.sync(ev);
    });

    // Make sure scroll.js wires the pin hooks for this section (idempotent).
    var S = win.SpareSetuScroll;
    if (S && typeof S.initScroll === 'function') {
      try {
        S.initScroll(root);
      } catch (e) {
        // Motion must never break the page.
      }
    }

    story.sync();
    return story;
  }

  function initAll(scope) {
    var base = scope && scope.querySelectorAll ? scope : doc;
    if (base !== doc && base.matches && base.matches(ROOT_SEL)) bind(base);
    toArray(base.querySelectorAll(ROOT_SEL)).forEach(bind);
  }

  win.V5Process = {
    init: bind,
    initAll: initAll
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', function () {
      initAll(doc);
    });
  } else {
    initAll(doc);
  }
})(window, document);
