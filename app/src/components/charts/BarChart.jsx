import { useId } from "react";
import { PALETTE, fmt, isNum, truncate } from "./chartUtils.js";
import EmptyChart from "./EmptyChart.jsx";
import Mark from "./Mark.jsx";

// Horizontal ranked bars. items: [{ label, value, color? }]
export default function BarChart({ items = [], title = "Bar chart", desc, emptyText, valueFormat }) {
  const id = useId();
  const data = items.filter((it) => it && isNum(it.value) && it.value > 0);
  if (!data.length) return <EmptyChart text={emptyText} />;

  const vf = valueFormat || ((v) => fmt(v));
  const W = 600;
  const rowH = 30;
  const labelW = 170;
  const valW = 92;
  const barMax = W - labelW - valW;
  const H = data.length * rowH + 8;
  const max = Math.max(...data.map((it) => it.value));
  const description = desc || "Ranked bars. " + data.map((it) => `${it.label} ${vf(it.value)}`).join(", ") + ".";

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-labelledby={`${id}-t ${id}-d`} focusable="false">
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        {data.map((it, i) => {
          const y = i * rowH + 4;
          const bw = Math.max(3, (it.value / max) * barMax);
          return (
            <g key={i}>
              <text x={labelW - 10} y={y + rowH / 2 + 4} textAnchor="end" className="chart-ink chart-strong">
                {truncate(it.label, 26)}
              </text>
              <Mark label={`${it.label}: ${vf(it.value)}`}>
                <rect x={labelW} y={y + 6} width={bw} height={rowH - 12} rx={3} fill={it.color || PALETTE[0]} />
              </Mark>
              <text x={labelW + bw + 8} y={y + rowH / 2 + 4} className="chart-ink">
                {vf(it.value)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
