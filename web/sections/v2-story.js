/* ==========================================================================
   v2 pinned story controller. Owner: visual agent (v2-story). Vanilla JS, classic script.

   Exposes window.SpareSetuStory.init(root = document). Safe to call many times:
   each section is wired once (data flag). Every DOM read is guarded.

   Contract with web/js/scroll.js:
     - scroll.js pins the section (data-pin-story, data-pin-steps="4"), sets
       data-pin-ready when motion is allowed, sets data-step, and dispatches
       CustomEvent 'scrollstory' on the section with detail {progress, step}.
     - This file listens for 'scrollstory' and fades each chapter in and out.
     - Without scroll.js, a small fallback computes the same progress from the
       section's position, so the story still works.
   Reduced motion or no pinning: every chapter is shown statically and the
   counter shows its final value. Nothing is hidden.
   ========================================================================== */
(function (win, doc) {
  'use strict';

  var COST_PER_HOUR = 120000;   // rupees per hour of stoppage (illustrative figure)
  var STOP_HOURS = 3;           // counter runs up to 3 hours of loss
  var FADE = 0.25;              // crossfade width, in chapter units
  var COUNTER_CHAPTER = 1;      // chapter index that holds the live counter (0-based)

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) return lo;
    return v < lo ? lo : v > hi ? hi : v;
  }

  function reducedMotion() {
    try {
      return !!(win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  // Indian digit grouping: 1234567 -> 12,34,567
  function formatINR(value) {
    var s = String(Math.max(0, Math.round(Number(value) || 0)));
    if (s.length <= 3) return s;
    var last3 = s.slice(-3);
    var head = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    return head + ',' + last3;
  }

  function isPinned(sec) {
    return sec.hasAttribute('data-pin-ready');
  }

  function chapters(sec) {
    var list = sec.querySelectorAll('.v2s-chap');
    return list ? Array.prototype.slice.call(list) : [];
  }

  // Opacity of chapter i at story progress p (0..1). Each chapter owns 1/n of the track;
  // it fades in over the last FADE of the previous chapter and fades out over the next FADE.
  function chapterOpacity(i, n, p) {
    var local = p * n - i;
    var fadeIn = i === 0 ? 1 : clamp((local + FADE) / FADE, 0, 1);
    var fadeOut = i === n - 1 ? 1 : clamp((1 + FADE - local) / FADE, 0, 1);
    return Math.min(fadeIn, fadeOut);
  }

  function renderCounter(sec, p, n, pinned) {
    var el = sec.querySelector('[data-v2s-counter]');
    if (!el) return;
    var f = pinned ? clamp(p * n - COUNTER_CHAPTER, 0, 1) : 1; // static: show final value
    var value = Math.round((f * STOP_HOURS * COST_PER_HOUR) / 100) * 100;
    var text = '\u20B9 ' + formatINR(value);
    if (el.textContent !== text) el.textContent = text;
  }

  function render(sec, progress) {
    var n = parseInt(sec.getAttribute('data-pin-steps'), 10);
    if (!(n >= 1)) n = 4;
    var p = clamp(progress, 0, 1);
    var pinned = isPinned(sec);
    var list = chapters(sec);

    for (var i = 0; i < list.length; i++) {
      var chap = list[i];
      if (!pinned) {
        // Static: clear any inline state so the CSS stacked layout shows everything.
        chap.style.opacity = '';
        chap.style.transform = '';
        chap.style.visibility = '';
        continue;
      }
      var o = chapterOpacity(i, n, p);
      chap.style.opacity = o.toFixed(3);
      chap.style.transform = 'translate3d(0,' + ((1 - o) * 24).toFixed(1) + 'px,0)';
      chap.style.visibility = o < 0.01 ? 'hidden' : 'visible';
      chap.classList.toggle('is-current', o >= 0.5);
    }

    renderCounter(sec, p, n, pinned);
    sec.style.setProperty('--v2s-progress', p.toFixed(4));
  }

  // Fallback progress when scroll.js is absent: same rule as scroll.js updateStories.
  function progressFromRect(sec) {
    var vh = win.innerHeight || (doc.documentElement ? doc.documentElement.clientHeight : 0) || 1;
    var rect = sec.getBoundingClientRect();
    var range = Math.max(1, rect.height - vh);
    return clamp(-rect.top / range, 0, 1);
  }

  function onScrollStory(e) {
    var sec = e.currentTarget;
    var detail = e.detail || {};
    render(sec, detail.progress);
  }

  var state = { sections: [], fallbackBound: false };

  function bindFallback() {
    if (state.fallbackBound || win.SpareSetuScroll) return;
    state.fallbackBound = true;
    var ticking = false;
    function onFrame() {
      ticking = false;
      for (var i = 0; i < state.sections.length; i++) {
        var sec = state.sections[i];
        if (!sec.isConnected) continue;
        render(sec, isPinned(sec) ? progressFromRect(sec) : 1);
      }
    }
    function onScroll() {
      if (ticking) return;
      ticking = true;
      if (win.requestAnimationFrame) win.requestAnimationFrame(onFrame);
      else win.setTimeout(onFrame, 16);
    }
    win.addEventListener('scroll', onScroll, { passive: true });
    win.addEventListener('resize', onScroll);
  }

  function init(root) {
    var scope = root || doc;
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    var secs = scope.querySelectorAll('.v2-story[data-pin-story]');
    for (var i = 0; i < secs.length; i++) {
      var sec = secs[i];
      if (sec.__v2s) continue;
      sec.__v2s = true;
      state.sections.push(sec);
      sec.addEventListener('scrollstory', onScrollStory);
      // Initial paint: static sections show everything; pinned ones start at their scroll position.
      render(sec, isPinned(sec) ? progressFromRect(sec) : 1);
    }
    if (state.sections.length) bindFallback();
  }

  // Static mode for a section also means no 'scrollstory' events; the initial render covers it.
  win.SpareSetuStory = { init: init, formatINR: formatINR, reducedMotion: reducedMotion };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', function () { init(doc); });
  } else {
    init(doc);
  }
})(window, document);
