/*! SpareSetu charts: hand-written SVG, no dependencies, no CDN.
 * Sets window.SpareSetuCharts = { lineChart, barChart, donutChart, funnel, sparkline, heatmap }.
 * Each chart takes (container, data, options). container is an element or a CSS selector.
 * - viewBox based, so it scales to the container width (360px to desktop).
 * - every SVG has <title> and <desc>; marks are focusable and show a tooltip on hover or focus.
 * - empty or all-zero data renders an empty state instead of a broken chart.
 */
(function (global) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var PALETTE = ['#6d28d9', '#b45309', '#a78bfa', '#b91c1c', '#d97706', '#c4b5fd', '#4c1d95', '#5b4e7a'];
  var GRID = '#ddd3f5';
  var INK = '#1e1433';
  var MUTED = '#5b4e7a';
  var uidSeq = 0;

  var CSS = [
    '.sc-host{min-width:0}',
    '.sc-wrap{position:relative;width:100%;min-width:0}',
    '.sc-svg{display:block;width:100%;height:auto;overflow:visible}',
    '.sc-svg text{font-size:14px;fill:' + MUTED + ';font-variant-numeric:tabular-nums}',
    '.sc-svg .sc-strong{fill:' + INK + ';font-weight:600}',
    '.sc-mark{cursor:pointer;outline:none}',
    '.sc-mark:focus-visible{outline:2px solid #6d28d9;outline-offset:2px}',
    '.sc-tip{position:absolute;z-index:5;pointer-events:none;transform:translate(-50%,calc(-100% - 12px));background:#f3efff;border:1px solid #6d28d9;color:' + INK + ';padding:6px 9px;border-radius:6px;font-size:12px;line-height:1.3;white-space:nowrap;box-shadow:0 8px 20px rgba(46, 16, 101,.6)}',
    '.sc-tip[hidden]{display:none}',
    '.sc-legend{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:#3b2c5e}',
    '.sc-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}',
    '.sc-legend.v{flex-direction:column;margin:0}',
    '.sc-donut{display:flex;flex-wrap:wrap;align-items:center;gap:16px}',
    '.sc-donut .sc-svg{width:200px;flex:0 0 200px}',
    '.sc-donut .sc-legend{flex:1 1 160px;margin:0}',
    '.sc-empty{display:flex;align-items:center;justify-content:center;min-height:120px;border:1px dashed ' + GRID + ';border-radius:8px;color:' + MUTED + ';font-size:13px;text-align:center;padding:12px}',
    '.sc-heat-scale{display:flex;align-items:center;gap:8px;font-size:11px;color:' + MUTED + ';margin-top:8px;flex-wrap:wrap}',
    '.sc-heat-scale b{display:inline-block;width:140px;height:8px;border-radius:4px;background:linear-gradient(90deg,#f5f2ff,#6d28d9)}'
  ].join('');

  function injectCss() {
    if (document.getElementById('sc-css')) return;
    var s = document.createElement('style');
    s.id = 'sc-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function uid(prefix) {
    uidSeq += 1;
    return prefix + '-' + uidSeq;
  }

  function resolve(c) {
    return typeof c === 'string' ? document.querySelector(c) : c;
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function fmt(n, decimals) {
    if (!isNum(n)) return '–';
    var d = decimals != null ? decimals : (Number.isInteger(n) ? 0 : 1);
    return n.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: 0 });
  }

  function niceMax(v) {
    if (!(v > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var f = v / p;
    var nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
    return nf * p;
  }

  function truncate(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  function svgEl(name, attrs, parent) {
    var n = document.createElementNS(NS, name);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] != null) n.setAttribute(k, String(attrs[k]));
      });
    }
    if (parent) parent.appendChild(n);
    return n;
  }

  function svgText(parent, x, y, str, attrs) {
    var t = svgEl('text', Object.assign({ x: x, y: y }, attrs || {}), parent);
    t.textContent = str;
    return t;
  }

  function empty(container, opts) {
    injectCss();
    container.classList.add('sc-host');
    var d = document.createElement('div');
    d.className = 'sc-empty';
    d.setAttribute('role', 'status');
    d.setAttribute('aria-label', (opts && opts.title ? opts.title + ': ' : '') + 'no data');
    d.textContent = (opts && opts.emptyText) || 'No data for this view yet.';
    container.replaceChildren(d);
    return null;
  }

  function frame(container, cfg) {
    injectCss();
    var id = uid('sc');
    var wrap = document.createElement('div');
    wrap.className = 'sc-wrap' + (cfg.cls ? ' ' + cfg.cls : '');
    var svg = svgEl('svg', {
      viewBox: '0 0 ' + cfg.w + ' ' + cfg.h,
      class: 'sc-svg',
      role: 'img',
      focusable: 'false',
      preserveAspectRatio: 'xMidYMid meet',
      'aria-labelledby': id + '-t ' + id + '-d'
    });
    var t = svgEl('title', { id: id + '-t' }, svg);
    t.textContent = cfg.title || 'Chart';
    var d = svgEl('desc', { id: id + '-d' }, svg);
    d.textContent = cfg.desc || cfg.title || '';
    wrap.appendChild(svg);
    var tip = document.createElement('div');
    tip.className = 'sc-tip';
    tip.hidden = true;
    tip.setAttribute('aria-hidden', 'true');
    wrap.appendChild(tip);
    container.classList.add('sc-host');
    container.replaceChildren(wrap);
    return { svg: svg, wrap: wrap, tip: tip };
  }

  function showTip(ctx, node, text) {
    var tip = ctx.tip;
    tip.textContent = text;
    tip.hidden = false;
    var wr = ctx.wrap.getBoundingClientRect();
    var nr = node.getBoundingClientRect();
    var x = nr.left + nr.width / 2 - wr.left;
    var y = nr.top - wr.top;
    var half = tip.offsetWidth / 2 + 4;
    x = Math.max(half, Math.min(wr.width - half, x));
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  // Makes a mark focusable and wires hover + keyboard focus tooltips.
  function bindMark(node, text, ctx) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', text);
    var show = function () { showTip(ctx, node, text); };
    var hide = function () { ctx.tip.hidden = true; };
    node.addEventListener('mouseenter', show);
    node.addEventListener('mouseleave', hide);
    node.addEventListener('focus', show);
    node.addEventListener('blur', hide);
    node.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hide();
    });
  }

  function legend(ctx, items, vertical) {
    var ul = document.createElement('ul');
    ul.className = 'sc-legend' + (vertical ? ' v' : '');
    ul.setAttribute('aria-label', 'Legend');
    items.forEach(function (it) {
      var li = document.createElement('li');
      var sw = document.createElement('i');
      sw.style.background = it.color;
      sw.setAttribute('aria-hidden', 'true');
      li.appendChild(sw);
      li.appendChild(document.createTextNode(it.text));
      ul.appendChild(li);
    });
    ctx.wrap.appendChild(ul);
  }

  /* ---------- lineChart ---------- */
  // data: { labels: [string], series: [{ name, values: [number], color? }] }
  function lineChart(container, data, opts) {
    container = resolve(container);
    opts = opts || {};
    var labels = (data && data.labels) || [];
    var series = ((data && data.series) || []).filter(function (s) {
      return s && Array.isArray(s.values) && s.values.length;
    });
    var all = [];
    series.forEach(function (s) { s.values.forEach(function (v) { if (isNum(v)) all.push(v); }); });
    var any = all.some(function (v) { return v > 0; });
    if (!labels.length || !any) return empty(container, opts);

    var W = 640, H = opts.height || 240;
    var m = { l: 48, r: 16, t: 16, b: 30 };
    var iw = W - m.l - m.r, ih = H - m.t - m.b;
    var n = labels.length;
    var maxV = niceMax(Math.max.apply(null, all));
    var X = function (i) { return m.l + (n > 1 ? i * iw / (n - 1) : iw / 2); };
    var Y = function (v) { return m.t + ih * (1 - v / maxV); };

    var desc = opts.desc || (series.map(function (s) {
      var peak = Math.max.apply(null, s.values);
      return s.name + ': peak ' + fmt(peak) + ', total ' + fmt(s.values.reduce(function (a, b) { return a + (b || 0); }, 0));
    }).join('. ') + '. Period ' + labels[0] + ' to ' + labels[n - 1] + '.');

    var ctx = frame(container, { w: W, h: H, title: opts.title || 'Line chart', desc: desc, cls: 'sc-line' });

    for (var k = 0; k <= 4; k++) {
      var yv = maxV * k / 4;
      svgEl('line', { x1: m.l, x2: W - m.r, y1: Y(yv), y2: Y(yv), stroke: GRID, 'stroke-width': 1 }, ctx.svg);
      svgText(ctx.svg, m.l - 8, Y(yv) + 4, fmt(yv), { 'text-anchor': 'end' });
    }
    var step = Math.max(1, Math.ceil(n / 7));
    for (var i = 0; i < n; i += step) {
      svgText(ctx.svg, X(i), H - 8, labels[i], { 'text-anchor': 'middle' });
    }

    var legendItems = [];
    series.forEach(function (s, si) {
      var color = s.color || PALETTE[si % PALETTE.length];
      legendItems.push({ color: color, text: s.name });
      var pts = s.values.map(function (v, j) { return X(j) + ',' + Y(isNum(v) ? v : 0); });
      svgEl('path', {
        d: 'M' + pts.join(' L'),
        fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
      }, ctx.svg);
      s.values.forEach(function (raw, j) {
        var v = isNum(raw) ? raw : 0;
        svgEl('circle', { cx: X(j), cy: Y(v), r: 3, fill: color, 'pointer-events': 'none' }, ctx.svg);
        var hit = svgEl('circle', { cx: X(j), cy: Y(v), r: 10, fill: 'transparent', class: 'sc-mark' }, ctx.svg);
        bindMark(hit, labels[j] + ' · ' + s.name + ': ' + fmt(v), ctx);
      });
    });
    if (series.length > 1) legend(ctx, legendItems, false);
    return ctx;
  }

  /* ---------- barChart (horizontal) ---------- */
  // data: { items: [{ label, value, color? }] }
  function barChart(container, data, opts) {
    container = resolve(container);
    opts = opts || {};
    var items = ((data && data.items) || []).filter(function (it) { return it && isNum(it.value) && it.value > 0; });
    if (!items.length) return empty(container, opts);

    var W = 600, rowH = 30, labelW = 170, valW = 92;
    var barMax = W - labelW - valW;
    var H = items.length * rowH + 8;
    var max = Math.max.apply(null, items.map(function (it) { return it.value; }));
    var vf = opts.valueFormat || function (v) { return fmt(v); };
    var desc = opts.desc || ('Ranked bars. ' + items.map(function (it) { return it.label + ' ' + vf(it.value); }).join(', ') + '.');
    var ctx = frame(container, { w: W, h: H, title: opts.title || 'Bar chart', desc: desc, cls: 'sc-bar' });

    items.forEach(function (it, i) {
      var y = i * rowH + 4;
      var bw = Math.max(3, it.value / max * barMax);
      var color = it.color || PALETTE[0];
      svgText(ctx.svg, labelW - 10, y + rowH / 2 + 4, truncate(it.label, 26), { 'text-anchor': 'end', fill: INK });
      var rect = svgEl('rect', { x: labelW, y: y + 6, width: bw, height: rowH - 12, rx: 3, fill: color, class: 'sc-mark' }, ctx.svg);
      bindMark(rect, it.label + ': ' + vf(it.value), ctx);
      svgText(ctx.svg, labelW + bw + 8, y + rowH / 2 + 4, vf(it.value), { 'text-anchor': 'start', fill: INK });
    });
    return ctx;
  }

  /* ---------- donutChart ---------- */
  // data: { items: [{ label, value, color? }] }; opts: { centerValue, centerLabel }
  function donutChart(container, data, opts) {
    container = resolve(container);
    opts = opts || {};
    var items = ((data && data.items) || []).filter(function (it) { return it && isNum(it.value) && it.value > 0; });
    var total = items.reduce(function (a, it) { return a + it.value; }, 0);
    if (!items.length || total <= 0) return empty(container, opts);

    var W = 260, H = 260, cx = 130, cy = 130, r = 86, sw = 26;
    var C = 2 * Math.PI * r;
    var desc = opts.desc || ('Donut chart of ' + fmt(total) + ' total. ' + items.map(function (it) {
      return it.label + ' ' + fmt(it.value) + ' (' + Math.round(it.value / total * 100) + '%)';
    }).join(', ') + '.');
    var ctx = frame(container, { w: W, h: H, title: opts.title || 'Donut chart', desc: desc, cls: 'sc-donut' });

    svgEl('circle', { cx: cx, cy: cy, r: r, fill: 'none', stroke: '#efe9ff', 'stroke-width': sw }, ctx.svg);
    var cum = 0;
    var legendItems = [];
    items.forEach(function (it, i) {
      var len = it.value / total * C;
      var color = it.color || PALETTE[i % PALETTE.length];
      var pct = Math.round(it.value / total * 100);
      var seg = svgEl('circle', {
        cx: cx, cy: cy, r: r, fill: 'none', stroke: color, 'stroke-width': sw,
        'stroke-dasharray': len.toFixed(2) + ' ' + (C - len).toFixed(2),
        'stroke-dashoffset': (-cum).toFixed(2),
        transform: 'rotate(-90 ' + cx + ' ' + cy + ')',
        class: 'sc-mark'
      }, ctx.svg);
      cum += len;
      bindMark(seg, it.label + ': ' + fmt(it.value) + ' (' + pct + '%)', ctx);
      legendItems.push({ color: color, text: it.label + ' · ' + fmt(it.value) + ' (' + pct + '%)' });
    });
    svgText(ctx.svg, cx, cy + 2, fmt(opts.centerValue != null ? opts.centerValue : total), { 'text-anchor': 'middle', 'font-size': 26, class: 'sc-strong' });
    if (opts.centerLabel) svgText(ctx.svg, cx, cy + 22, opts.centerLabel, { 'text-anchor': 'middle', 'font-size': 12 });
    legend(ctx, legendItems, true);
    return ctx;
  }

  /* ---------- funnel ---------- */
  // data: { items: [{ label, value }] } ordered from first stage to last
  function funnel(container, data, opts) {
    container = resolve(container);
    opts = opts || {};
    var items = ((data && data.items) || []).filter(function (it) { return it && isNum(it.value); });
    var max = items.length ? Math.max.apply(null, items.map(function (it) { return it.value; })) : 0;
    if (!items.length || max <= 0) return empty(container, opts);

    var W = 600, rowH = 40, gap = 8, labelW = 150, barX = 160, barW = 380;
    var H = items.length * (rowH + gap) - gap + 8;
    var desc = opts.desc || ('Funnel. ' + items.map(function (it, i) {
      return it.label + ' ' + fmt(it.value);
    }).join(', ') + '.');
    var ctx = frame(container, { w: W, h: H, title: opts.title || 'Funnel', desc: desc, cls: 'sc-funnel' });

    items.forEach(function (it, i) {
      var y = i * (rowH + gap) + 4;
      var w = Math.max(36, it.value / max * barW);
      var x = barX + (barW - w) / 2;
      var opacity = 1 - (items.length > 1 ? i * 0.5 / (items.length - 1) : 0);
      var prev = i > 0 ? items[i - 1].value : null;
      var conv = prev ? Math.round(it.value / prev * 100) + '% of previous' : 'entry';
      svgText(ctx.svg, 0, y + rowH / 2 + 4, it.label, { fill: INK, 'font-size': 13 });
      var rect = svgEl('rect', { x: x, y: y, width: w, height: rowH, rx: 4, fill: '#6d28d9', 'fill-opacity': opacity.toFixed(2), class: 'sc-mark' }, ctx.svg);
      bindMark(rect, it.label + ': ' + fmt(it.value) + ' (' + conv + ')', ctx);
      svgText(ctx.svg, x + w / 2, y + rowH / 2 + 5, fmt(it.value), { 'text-anchor': 'middle', fill: opacity >= 0.7 ? '#ffffff' : INK, 'font-size': 13, 'font-weight': 600, 'pointer-events': 'none' });
      if (prev) svgText(ctx.svg, W, y + rowH / 2 + 4, Math.round(it.value / prev * 100) + '%', { 'text-anchor': 'end' });
    });
    return ctx;
  }

  /* ---------- sparkline ---------- */
  // data: number[] or { values: number[] }; opts: { color, width, height, title }
  function sparkline(container, data, opts) {
    container = resolve(container);
    opts = opts || {};
    var values = (Array.isArray(data) ? data : (data && data.values) || []).map(function (v) { return isNum(v) ? v : 0; });
    if (values.length < 2) return empty(container, Object.assign({ emptyText: '—' }, opts));

    var W = opts.width || 160, H = opts.height || 36, p = 2;
    var min = Math.min.apply(null, values), max = Math.max.apply(null, values);
    var span = max - min || 1;
    var color = opts.color || PALETTE[0];
    var X = function (i) { return p + i * (W - 2 * p) / (values.length - 1); };
    var Y = function (v) { return H - p - (v - min) / span * (H - 2 * p); };
    var last = values[values.length - 1];
    var desc = (opts.title || 'Trend') + ': ' + values.length + ' points, from ' + fmt(values[0]) + ' to ' + fmt(last) + ', range ' + fmt(min) + ' to ' + fmt(max) + '.';
    var ctx = frame(container, { w: W, h: H, title: opts.title || 'Sparkline', desc: desc, cls: 'sc-spark-wrap' });
    ctx.svg.classList.add('sc-spark');
    var pts = values.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); });
    svgEl('path', { d: 'M' + X(0) + ',' + (H - p) + ' L' + pts.join(' L') + ' L' + X(values.length - 1) + ',' + (H - p) + ' Z', fill: color, 'fill-opacity': 0.14, stroke: 'none' }, ctx.svg);
    svgEl('path', { d: 'M' + pts.join(' L'), fill: 'none', stroke: color, 'stroke-width': 1.8, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, ctx.svg);
    svgEl('circle', { cx: X(values.length - 1), cy: Y(last), r: 2.8, fill: color }, ctx.svg);
    var hit = svgEl('rect', { x: 0, y: 0, width: W, height: H, fill: 'transparent', class: 'sc-mark' }, ctx.svg);
    bindMark(hit, (opts.title || 'Trend') + ': latest ' + fmt(last) + ', range ' + fmt(min) + ' to ' + fmt(max), ctx);
    return ctx;
  }

  /* ---------- heatmap ---------- */
  // data: { rows: [string], cols: [string], values: number[][] } (values[row][col])
  function heatmap(container, data, opts) {
    container = resolve(container);
    opts = opts || {};
    var rows = (data && data.rows) || [];
    var cols = (data && data.cols) || [];
    var vals = (data && data.values) || [];
    var max = 0;
    vals.forEach(function (r) { (r || []).forEach(function (v) { if (isNum(v) && v > max) max = v; }); });
    if (!rows.length || !cols.length || max <= 0) return empty(container, opts);

    var W = 720, labelW = 140, top = 22, cellH = opts.cellH || 24;
    var nR = rows.length, nC = cols.length;
    var cw = (W - labelW) / nC;
    var H = top + nR * cellH + 4;
    var every = opts.colLabelEvery || Math.max(1, Math.ceil(nC / 8));
    var desc = opts.desc || ('Heatmap of ' + nR + ' rows by ' + nC + ' columns. Peak cell ' + fmt(max) + ' requests.');
    var ctx = frame(container, { w: W, h: H, title: opts.title || 'Heatmap', desc: desc, cls: 'sc-heat' });

    for (var j = 0; j < nC; j++) {
      if (j % every === 0) svgText(ctx.svg, labelW + j * cw + cw / 2, 14, cols[j], { 'text-anchor': 'middle' });
    }
    var cells = [];
    var setActive = function (ai, aj) {
      cells.forEach(function (row, i) {
        row.forEach(function (c, jj) { c.setAttribute('tabindex', i === ai && jj === aj ? '0' : '-1'); });
      });
    };
    for (var i = 0; i < nR; i++) {
      svgText(ctx.svg, labelW - 8, top + i * cellH + cellH / 2 + 4, truncate(rows[i], 18), { 'text-anchor': 'end', fill: INK });
      cells[i] = [];
      for (var jc = 0; jc < nC; jc++) {
        var v = isNum((vals[i] || [])[jc]) ? vals[i][jc] : 0;
        var fill = v > 0 ? 'rgba(124, 58, 237,' + (0.18 + 0.82 * v / max).toFixed(3) + ')' : '#f5f2ff';
        var cell = svgEl('rect', {
          x: labelW + jc * cw + 0.5, y: top + i * cellH + 1,
          width: Math.max(1, cw - 1.5), height: cellH - 2, rx: 2, fill: fill, class: 'sc-mark'
        }, ctx.svg);
        bindMark(cell, rows[i] + ', ' + cols[jc] + ': ' + fmt(v) + ' requests', ctx);
        cell.setAttribute('tabindex', i === 0 && jc === 0 ? '0' : '-1');
        cells[i][jc] = cell;
        if (nC <= 14 && cw >= 24) {
          svgText(ctx.svg, labelW + jc * cw + cw / 2, top + i * cellH + cellH / 2 + 4, String(v), { 'text-anchor': 'middle', fill: v / max > 0.55 ? '#f3efff' : INK, 'pointer-events': 'none' });
        }
      }
    }
    // Roving tabindex: one tab stop for the whole grid, arrow keys move between cells.
    ctx.svg.addEventListener('focusin', function (e) {
      for (var a = 0; a < nR; a++) for (var b = 0; b < nC; b++) if (cells[a][b] === e.target) setActive(a, b);
    });
    ctx.svg.addEventListener('keydown', function (e) {
      var target = null, ai = -1, aj = -1;
      for (var a = 0; a < nR && ai < 0; a++) for (var b = 0; b < nC; b++) if (cells[a][b] === e.target) { ai = a; aj = b; break; }
      if (ai < 0) return;
      var ni = ai, nj = aj;
      if (e.key === 'ArrowRight') nj = Math.min(nC - 1, aj + 1);
      else if (e.key === 'ArrowLeft') nj = Math.max(0, aj - 1);
      else if (e.key === 'ArrowDown') ni = Math.min(nR - 1, ai + 1);
      else if (e.key === 'ArrowUp') ni = Math.max(0, ai - 1);
      else return;
      e.preventDefault();
      target = cells[ni][nj];
      setActive(ni, nj);
      target.focus();
    });

    var scale = document.createElement('div');
    scale.className = 'sc-heat-scale';
    scale.setAttribute('aria-hidden', 'true');
    scale.innerHTML = '<span>Fewer</span><b></b><span>More (peak ' + fmt(max) + ')</span>';
    ctx.wrap.appendChild(scale);
    return ctx;
  }

  global.SpareSetuCharts = {
    lineChart: lineChart,
    barChart: barChart,
    donutChart: donutChart,
    funnel: funnel,
    sparkline: sparkline,
    heatmap: heatmap,
    PALETTE: PALETTE
  };
})(typeof window !== 'undefined' ? window : this);
