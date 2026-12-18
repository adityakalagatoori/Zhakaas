/* ==========================================================================
   SpareSetu v4 stats band. Owner: visual agent (v4-stats). Vanilla JS, no libraries.

   Loads web/data/{requests,factories,suppliers,clusters}.json, derives six stats,
   writes data-count-to on each [data-count-target] counter, then hands the band to
   SpareSetuScroll.initScroll() so scroll.js does the count-up and Indian grouping.

   - Every fetch has a timeout. Any failure keeps the fixed fallback for that stat.
   - Counters are wired only after data resolves, so scroll.js never binds a
     fallback value twice.
   - Reduced motion or slow network: scroll.js shows the final numbers at once.
   - Safe to call init() many times: each band is wired once.
   ========================================================================== */
(function (win, doc) {
  'use strict';

  var FETCH_TIMEOUT_MS = 4000;
  var SERVED = { matched: 1, dispatched: 1, delivered: 1, closed: 1 };
  var DONE = { delivered: 1, closed: 1 };

  // Base URL for web/data/, derived from this script's own src (defaults to ../data/).
  function dataBase() {
    var scripts = doc.getElementsByTagName('script');
    for (var i = scripts.length - 1; i >= 0; i--) {
      var src = scripts[i].getAttribute('src') || '';
      if (/v4-stats\.js(\?|#|$)/.test(src)) {
        return src.replace(/sections\/v4-stats\.js.*$/, 'data/');
      }
    }
    return '../data/';
  }

  function fetchJson(url) {
    var ctrl = typeof win.AbortController === 'function' ? new win.AbortController() : null;
    var timer = win.setTimeout(function () { if (ctrl) ctrl.abort(); }, FETCH_TIMEOUT_MS);
    var opts = ctrl ? { signal: ctrl.signal, cache: 'no-cache' } : { cache: 'no-cache' };
    return win.fetch(url, opts)
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) { win.clearTimeout(timer); return json; },
            function (err) { win.clearTimeout(timer); throw err; });
  }

  // Resolve to the array, or null when the file is missing or broken.
  function loadList(base, name) {
    return fetchJson(base + name + '.json').then(
      function (json) { return Array.isArray(json) ? json : null; },
      function () { return null; }
    );
  }

  function toNumber(v) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : 0;
  }

  function hoursBetween(a, b) {
    var t0 = Date.parse(a);
    var t1 = Date.parse(b);
    if (!isFinite(t0) || !isFinite(t1) || t1 < t0) return null;
    return (t1 - t0) / 3600000;
  }

  // Derive the six stats. Returns an object keyed by data-count-target; a key is
  // absent when its source data is missing or empty, so the fallback stays.
  function derive(requests, factories, suppliers, clusters) {
    var out = {};

    if (requests && requests.length) {
      var served = requests.filter(function (r) { return r && SERVED[r.status]; });
      var factoriesSeen = {};
      requests.forEach(function (r) { if (r && r.factory_id) factoriesSeen[r.factory_id] = true; });
      var nFactories = Object.keys(factoriesSeen).length;
      if (nFactories) out.factories = nFactories;

      var matched = served.filter(function (r) { return !!r.part_id; });
      if (matched.length) out.parts = matched.length;

      var hours = [];
      var downtime = 0;
      served.forEach(function (r) {
        downtime += toNumber(r.downtime_hours_at_request);
        if (DONE[r.status]) {
          var h = hoursBetween(r.created_at, r.updated_at);
          if (h !== null) hours.push(h);
        }
      });
      if (hours.length) {
        var sum = hours.reduce(function (a, b) { return a + b; }, 0);
        out.hours = Math.round((sum / hours.length) * 10) / 10;
      }
      if (downtime > 0) out.downtime = Math.round(downtime);
    } else if (factories && factories.length) {
      out.factories = factories.length;
    }

    if (suppliers && suppliers.length) {
      var verified = suppliers.filter(function (s) { return s && s.verified; }).length;
      out.suppliers = verified || suppliers.length;
    }

    if (clusters && clusters.length) {
      var ids = {};
      clusters.forEach(function (c) { if (c && c.id) ids[c.id] = true; });
      var n = Object.keys(ids).length;
      if (n) out.districts = n;
    }
    return out;
  }

  function fallbackOf(el) {
    return toNumber(el.getAttribute('data-fallback'));
  }

  // Write the derived value onto the counter, or keep the fallback.
  function applyValues(root, values) {
    var els = root.querySelectorAll('[data-count-target]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var key = el.getAttribute('data-count-target');
      var value = values.hasOwnProperty(key) ? values[key] : fallbackOf(el);
      if (!isFinite(value) || value <= 0) continue;
      el.setAttribute('data-count-to', String(value));
    }
  }

  // Plain fallback when scroll.js is not loaded: write the final text directly.
  function writeFinal(root) {
    var els = root.querySelectorAll('[data-count-to]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var target = toNumber(el.getAttribute('data-count-to'));
      var dec = parseInt(el.getAttribute('data-decimals'), 10) || 0;
      var fixed = dec > 0 ? target.toFixed(dec) : String(Math.round(target));
      var parts = fixed.split('.');
      var grouped = parts[0].length <= 3 ? parts[0] :
        parts[0].slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + parts[0].slice(-3);
      el.textContent = grouped + (parts[1] ? '.' + parts[1] : '') + (el.getAttribute('data-suffix') || '');
    }
  }

  function runScroll(root) {
    if (win.SpareSetuScroll && typeof win.SpareSetuScroll.initScroll === 'function') {
      win.SpareSetuScroll.initScroll(root);
    } else {
      writeFinal(root);
    }
  }

  function init(root) {
    root = root || doc;
    var bands = root.querySelectorAll ? root.querySelectorAll('[data-v4-stats]') : [];
    for (var b = 0; b < bands.length; b++) {
      (function (band) {
        if (band.__v4Stats) return;
        band.__v4Stats = true;
        var base = dataBase();
        Promise.all([
          loadList(base, 'requests'),
          loadList(base, 'factories'),
          loadList(base, 'suppliers'),
          loadList(base, 'clusters')
        ]).then(function (lists) {
          var values = derive(lists[0], lists[1], lists[2], lists[3]);
          applyValues(band, values);
          runScroll(band);
        }, function () {
          // Should not happen (loadList never rejects), but keep fallbacks visible.
          runScroll(band);
        });
      })(bands[b]);
    }
  }

  win.SpareSetuStats = { init: init, derive: derive };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', function () { init(doc); });
  } else {
    init(doc);
  }
})(window, document);
