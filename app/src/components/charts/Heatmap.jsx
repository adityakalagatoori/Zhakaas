import { useId, useRef, useState } from "react";
import { INK, fmt, isNum, truncate } from "./chartUtils.js";
import EmptyChart from "./EmptyChart.jsx";
import Mark from "./Mark.jsx";

// rows: cluster labels; cols: day labels; values[row][col] = request count.
// One tab stop for the whole grid; arrow keys move between cells.
export default function Heatmap({ rows = [], cols = [], values = [], title = "Heatmap", desc, colLabelEvery, emptyText }) {
  const id = useId();
  const cellRefs = useRef([]);
  const [active, setActive] = useState({ r: 0, c: 0 });

  let max = 0;
  values.forEach((r) => (r || []).forEach((v) => { if (isNum(v) && v > max) max = v; }));
  const nR = rows.length;
  const nC = cols.length;
  if (!nR || !nC || max <= 0) return <EmptyChart text={emptyText} />;

  const W = 720;
  const labelW = 140;
  const top = 22;
  const cellH = 24;
  const cw = (W - labelW) / nC;
  const H = top + nR * cellH + 4;
  const every = colLabelEvery || Math.max(1, Math.ceil(nC / 8));
  const description = desc || `Heatmap of ${nR} rows by ${nC} columns. Peak cell ${fmt(max)} requests.`;

  const MOVES = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] };
  const onKeyDown = (e) => {
    const move = MOVES[e.key];
    if (!move) return;
    e.preventDefault();
    const r = Math.min(nR - 1, Math.max(0, active.r + move[0]));
    const c = Math.min(nC - 1, Math.max(0, active.c + move[1]));
    setActive({ r, c });
    cellRefs.current[r]?.[c]?.focus();
  };

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="chart-svg"
        role="img"
        aria-labelledby={`${id}-t ${id}-d`}
        focusable="false"
        onKeyDown={onKeyDown}
      >
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        {cols.map((c, j) =>
          j % every === 0 ? (
            <text key={j} x={labelW + j * cw + cw / 2} y={14} textAnchor="middle">
              {c}
            </text>
          ) : null
        )}
        {rows.map((rowLabel, i) => (
          <g key={i}>
            <text x={labelW - 8} y={top + i * cellH + cellH / 2 + 4} textAnchor="end" className="chart-ink">
              {truncate(rowLabel, 18)}
            </text>
            {cols.map((colLabel, j) => {
              const v = isNum(values[i]?.[j]) ? values[i][j] : 0;
              const fill = v > 0 ? `rgba(124, 58, 237, ${(0.18 + (0.82 * v) / max).toFixed(3)})` : "#f5f2ff";
              const isActive = active.r === i && active.c === j;
              return (
                <Mark
                  key={j}
                  label={`${rowLabel}, ${colLabel}: ${fmt(v)} requests`}
                  tabIndex={isActive ? 0 : -1}
                  ref={(el) => {
                    if (!cellRefs.current[i]) cellRefs.current[i] = [];
                    cellRefs.current[i][j] = el;
                  }}
                  onFocus={() => setActive({ r: i, c: j })}
                >
                  <rect
                    x={labelW + j * cw + 0.5}
                    y={top + i * cellH + 1}
                    width={Math.max(1, cw - 1.5)}
                    height={cellH - 2}
                    rx={2}
                    fill={fill}
                  />
                  {nC <= 14 && cw >= 24 && (
                    <text
                      x={labelW + j * cw + cw / 2}
                      y={top + i * cellH + cellH / 2 + 4}
                      textAnchor="middle"
                      fill={v / max > 0.55 ? "#f3efff" : INK}
                      pointerEvents="none"
                    >
                      {String(v)}
                    </text>
                  )}
                </Mark>
              );
            })}
          </g>
        ))}
      </svg>
      <div className="chart-heat-scale" aria-hidden="true">
        <span>Fewer</span>
        <b />
        <span>More (peak {fmt(max)})</span>
      </div>
    </div>
  );
}
