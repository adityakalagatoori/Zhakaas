/* SpareSetu v7: Before and After comparison (owner: visual agent V7).
 * Classic script (no modules) so it works from any page with <script defer>.
 * Mount: any [data-v7-compare] element. Exposes window.SpareSetuV7Compare.
 */
(function () {
  'use strict';

  var MIN = 0;
  var MAX = 100;
  var STEP = 2;
  var BIG_STEP = 10;
  var START = 50;
  var INTRO_MS = 900;

  var reduceQuery = (window.matchMedia)
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  function prefersReducedMotion() {
    return !!(reduceQuery && reduceQuery.matches);
  }

  function clamp(v) {
    if (isNaN(v)) return START;
    return Math.max(MIN, Math.min(MAX, v));
  }

  function setup(root) {
    if (!root || root.__v7cReady) return root && root.__v7cApi;

    var stage = root.querySelector('[data-v7c-stage]');
    var handle = root.querySelector('[data-v7c-divider]');
    if (!stage || !handle) return null;

    root.__v7cReady = true;
    var pos = clamp(parseFloat(handle.getAttribute('aria-valuenow')));
    var dragging = false;
    var pointerId = null;
    var introTimer = null;

    function render(value) {
      pos = clamp(value);
      var rounded = Math.round(pos);
      stage.style.setProperty('--v7c-pos', pos.toFixed(2) + '%');
      handle.setAttribute('aria-valuenow', String(rounded));
      handle.setAttribute('aria-valuetext', rounded + '% after shown');
    }

    function valueFromClientX(clientX) {
      var rect = stage.getBoundingClientRect();
      if (!rect.width) return pos;
      return ((clientX - rect.left) / rect.width) * 100;
    }

    function stopIntro() {
      if (introTimer) {
        cancelAnimationFrame(introTimer);
        introTimer = null;
      }
    }

    // ----- Pointer: drag anywhere on the stage, touch friendly -----
    stage.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      stopIntro();
      dragging = true;
      pointerId = event.pointerId;
      try { stage.setPointerCapture(pointerId); } catch (e) { /* older browsers */ }
      root.classList.add('is-dragging');
      handle.focus({ preventScroll: true });
      render(valueFromClientX(event.clientX));
      event.preventDefault();
    });

    stage.addEventListener('pointermove', function (event) {
      if (!dragging || event.pointerId !== pointerId) return;
      render(valueFromClientX(event.clientX));
    });

    function endDrag(event) {
      if (!dragging) return;
      if (event && event.pointerId !== pointerId) return;
      dragging = false;
      try { stage.releasePointerCapture(pointerId); } catch (e) { /* already released */ }
      pointerId = null;
      root.classList.remove('is-dragging');
    }

    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('lostpointercapture', endDrag);

    // ----- Keyboard: role slider -----
    handle.addEventListener('keydown', function (event) {
      var step = event.shiftKey ? BIG_STEP : STEP;
      var next = null;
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
    });

    // ----- Intro sweep: skipped entirely under reduced motion -----
    function introSweep() {
      if (prefersReducedMotion() || !('requestAnimationFrame' in window)) return;
      var from = pos;
      var to = START;
      var start = null;
      var startPos = Math.min(from, 30);
      // Start a little to the left, then settle at the default value.
      render(startPos);
      function frame(ts) {
        if (start === null) start = ts;
        var t = Math.min(1, (ts - start) / INTRO_MS);
        var eased = 1 - Math.pow(1 - t, 3);
        render(startPos + (to - startPos) * eased);
        introTimer = t < 1 ? requestAnimationFrame(frame) : null;
      }
      introTimer = requestAnimationFrame(frame);
    }

    // Initial value from markup (or START), then optional intro when visible.
    render(isNaN(pos) ? START : pos);

    if ('IntersectionObserver' in window && !prefersReducedMotion()) {
      var io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            io.disconnect();
            introSweep();
            break;
          }
        }
      }, { threshold: 0.35 });
      io.observe(root);
    }

    var api = {
      root: root,
      get value() { return pos; },
      set: function (value) { stopIntro(); render(value); },
      destroy: function () { stopIntro(); }
    };
    root.__v7cApi = api;
    return api;
  }

  function initAll(scope) {
    var list = (scope || document).querySelectorAll('[data-v7-compare]');
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var api = setup(list[i]);
      if (api) out.push(api);
    }
    return out;
  }

  window.SpareSetuV7Compare = {
    init: setup,
    initAll: initAll
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { initAll(); });
  } else {
    initAll();
  }
})();
