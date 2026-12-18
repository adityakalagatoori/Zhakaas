/* SpareSetu v3 supply-flow section. Owner: visual agent (v3).
 * Plain script (no ES module exports) so it runs with a defer tag and passes `node --check`.
 * Scroll-linked, not timer-driven: progress comes from the section's position in the viewport.
 * Reduced motion: the completed diagram is shown and no scroll listener is attached.
 */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  // Segment windows on the 0..1 progress scale.
  // Each animated line draws between `from` and `to`.
  var LINES = [
    { key: 'supplier-factory', from: 0.0, to: 0.30, a: 'supplier', b: 'factory' },
    { key: 'factory-dealer',   from: 0.30, to: 0.60, a: 'factory', b: 'dealer' },
    { key: 'factory-repair',   from: 0.35, to: 0.65, a: 'factory', b: 'repair' }
  ];

  // Node reveal windows: each node fades and rises over [at, at + 0.12].
  var NODES = [
    { key: 'supplier', at: 0.0 },
    { key: 'factory',  at: 0.24 },
    { key: 'dealer',   at: 0.62 },
    { key: 'repair',   at: 0.66 }
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function window01(p, from, to) {
    if (to <= from) return p >= to ? 1 : 0;
    return clamp((p - from) / (to - from), 0, 1);
  }

  function init(root) {
    var diagram = root.querySelector('[data-flow-diagram]');
    var svg = root.querySelector('[data-flow-svg]');
    if (!diagram || !svg) return;

    var reduceQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

    var nodeEls = {};
    NODES.forEach(function (n) {
      nodeEls[n.key] = diagram.querySelector('[data-flow-node="' + n.key + '"]');
    });

    var lineEls = {};
    var trackEls = {};
    var dotEls = {};
    LINES.forEach(function (l) {
      lineEls[l.key] = svg.querySelector('[data-flow-line="' + l.key + '"]');
      trackEls[l.key] = svg.querySelector('[data-flow-track="' + l.key + '"]');
      dotEls[l.key] = svg.querySelector('[data-flow-dot="' + l.key + '"]');
    });

    var lastP = -1;
    var rafPending = false;
    var lengths = {};
    var attached = false;

    // Build the cubic path between two node cards, measured in the diagram's pixel space.
    function anchorPoints(aEl, bEl, box) {
      var ar = aEl.getBoundingClientRect();
      var br = bEl.getBoundingClientRect();
      var ax = ar.left - box.left, ay = ar.top - box.top;
      var bx = br.left - box.left, by = br.top - box.top;
      var acx = ax + ar.width / 2, acy = ay + ar.height / 2;
      var bcx = bx + br.width / 2, bcy = by + br.height / 2;
      var dx = bcx - acx, dy = bcy - acy;
      var p1, p2, c1, c2;

      if (Math.abs(dx) >= Math.abs(dy)) {
        // Horizontal link: right edge of the left card to left edge of the right card.
        if (dx >= 0) {
          p1 = { x: ax + ar.width, y: acy };
          p2 = { x: bx, y: bcy };
        } else {
          p1 = { x: ax, y: acy };
          p2 = { x: bx + br.width, y: bcy };
        }
        var mx = (p1.x + p2.x) / 2;
        c1 = { x: mx, y: p1.y };
        c2 = { x: mx, y: p2.y };
      } else {
        // Vertical link: bottom edge of the upper card to top edge of the lower card.
        if (dy >= 0) {
          p1 = { x: acx, y: ay + ar.height };
          p2 = { x: bcx, y: by };
        } else {
          p1 = { x: acx, y: ay };
          p2 = { x: bcx, y: by + br.height };
        }
        var my = (p1.y + p2.y) / 2;
        c1 = { x: p1.x, y: my };
        c2 = { x: p2.x, y: my };
      }

      return { p1: p1, c1: c1, c2: c2, p2: p2 };
    }

    function d(pts) {
      return 'M' + pts.p1.x.toFixed(1) + ' ' + pts.p1.y.toFixed(1) +
        ' C' + pts.c1.x.toFixed(1) + ' ' + pts.c1.y.toFixed(1) + ' ' +
        pts.c2.x.toFixed(1) + ' ' + pts.c2.y.toFixed(1) + ' ' +
        pts.p2.x.toFixed(1) + ' ' + pts.p2.y.toFixed(1);
    }

    // Measure and redraw every path. Called on init and on resize.
    function layout() {
      var box = diagram.getBoundingClientRect();
      var w = Math.max(1, box.width), h = Math.max(1, box.height);
      svg.setAttribute('viewBox', '0 0 ' + w.toFixed(0) + ' ' + h.toFixed(0));

      LINES.forEach(function (l) {
        var pts = anchorPoints(nodeEls[l.a], nodeEls[l.b], box);
        var pathD = d(pts);
        lineEls[l.key].setAttribute('d', pathD);
        trackEls[l.key].setAttribute('d', pathD);
        lengths[l.key] = lineEls[l.key].getTotalLength ? lineEls[l.key].getTotalLength() : 0;
      });
      lastP = -1; // force a repaint with the new geometry
      schedule();
    }

    // Apply progress p (0..1) to the section, lines, dots and nodes.
    function paint(p) {
      root.style.setProperty('--p', p.toFixed(4));

      LINES.forEach(function (l) {
        var seg = window01(p, l.from, l.to);
        var line = lineEls[l.key];
        line.style.setProperty('--seg', seg.toFixed(4));

        var dot = dotEls[l.key];
        var len = lengths[l.key] || 0;
        if (seg > 0 && seg < 1 && len > 0 && dot.getPointAtLength) {
          var pt = line.getPointAtLength(seg * len);
          dot.setAttribute('cx', pt.x.toFixed(1));
          dot.setAttribute('cy', pt.y.toFixed(1));
          dot.style.setProperty('--dot-o', '1');
        } else {
          dot.style.setProperty('--dot-o', '0');
        }
      });

      NODES.forEach(function (n) {
        var el = nodeEls[n.key];
        if (el) el.style.setProperty('--n', window01(p, n.at, n.at + 0.12).toFixed(4));
      });
    }

    // Progress from the section's scroll position.
    // Pinned (sticky) on large screens: progress runs while the stage is held.
    // Otherwise: progress runs as the section travels through the viewport.
    function computeProgress() {
      var rect = root.getBoundingClientRect();
      var vh = window.innerHeight || document.documentElement.clientHeight || 800;
      var H = rect.height;
      var stage = root.querySelector('.v3-flow__stage');
      var pinned = stage && window.getComputedStyle(stage).position === 'sticky';
      var p;
      if (pinned) {
        var span = Math.max(1, H - vh);
        p = clamp(-rect.top / span, 0, 1);
      } else {
        var start = vh * 0.85;
        var len = H * 0.7 + vh * 0.15;
        p = clamp((start - rect.top) / Math.max(1, len), 0, 1);
      }
      return p;
    }

    function onFrame() {
      rafPending = false;
      var p = computeProgress();
      if (Math.abs(p - lastP) > 0.0005) {
        lastP = p;
        paint(p);
      }
    }

    function schedule() {
      // Only scroll-linked mode repaints from scroll position; reduced motion stays on the static end state.
      if (!attached || rafPending) return;
      rafPending = true;
      window.requestAnimationFrame(onFrame);
    }

    function onScroll() { schedule(); }
    function onResize() { layout(); }

    function attach() {
      if (attached) return;
      attached = true;
      window.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onResize);
    }

    function detach() {
      if (!attached) return;
      attached = false;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    }

    // Reduced motion: show the completed diagram, no scroll-linked motion.
    function applyMotionPreference() {
      var reduce = reduceQuery && reduceQuery.matches;
      if (reduce) {
        detach();
        root.classList.remove('is-js');
        // Static completed state: every line drawn, every node visible.
        root.classList.add('is-static');
        layout();
        paint(1);
        lastP = 1;
        // Remove inline geometry-dependent state that the static layout does not need.
        LINES.forEach(function (l) { dotEls[l.key].style.setProperty('--dot-o', '0'); });
      } else {
        root.classList.remove('is-static');
        root.classList.add('is-js');
        layout(); // measure after the is-js class so the pinned layout is in place
        attach();
        schedule();
      }
    }

    applyMotionPreference();

    if (reduceQuery) {
      var onChange = function () { applyMotionPreference(); };
      if (reduceQuery.addEventListener) reduceQuery.addEventListener('change', onChange);
      else if (reduceQuery.addListener) reduceQuery.addListener(onChange);
    }

    // Keep geometry right when the card sizes change (fonts loading, wrapping).
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () { layout(); });
      ro.observe(diagram);
    }

    // Font loading can shift card positions after first paint.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { layout(); });
    }
  }

  function boot() {
    var sections = document.querySelectorAll('[data-v3-flow]');
    for (var i = 0; i < sections.length; i++) init(sections[i]);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
