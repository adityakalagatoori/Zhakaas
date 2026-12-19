import { useId } from "react";
import { INK, fmt, isNum } from "./chartUtils.js";
import EmptyChart from "./EmptyChart.jsx";
import Mark from "./Mark.jsx";

// items: [{ label, value }] ordered from first stage to last. Each bar shows its share of the one before.
export default function Funnel({ items = [], title = "Funnel", desc, emptyText }) {
  const id = useId();
  const data = items.filter((it) => it && isNum(it.value));
  const max = data.length ? Math.max(...data.map((it) => it.value)) : 0;
  if (!data.length || max <= 0) return <EmptyChart text={emptyText} />;

  const W = 600;
  const rowH = 40;
  const gap = 8;
  const barX = 160;
  const barW = 380;
  const H = data.length * (rowH + gap) - gap + 8;
  const description =
    desc || "Funnel. " + data.map((it) => `${it.label} ${fmt(it.value)}`).join(", ") + ".";

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-labelledby={`${id}-t ${id}-d`} focusable="false">
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        {data.map((it, i) => {
          const y = i * (rowH + gap) + 4;
          const w = Math.max(36, (it.value / max) * barW);
          const x = barX + (barW - w) / 2;
          const opacity = Number((1 - (data.length > 1 ? (i * 0.5) / (data.length - 1) : 0)).toFixed(2));
          const prev = i > 0 ? data[i - 1].value : null;
          const share = prev != null && prev > 0 ? Math.round((it.value / prev) * 100) : null;
          const conv = share == null ? "entry" : `${share}% of previous`;
          return (
            <g key={i}>
              <text x={0} y={y + rowH / 2 + 4} fontSize={13} className="chart-ink">
                {it.label}
              </text>
              <Mark label={`${it.label}: ${fmt(it.value)} (${conv})`}>
                <rect x={x} y={y} width={w} height={rowH} rx={4} fill="#6d28d9" fillOpacity={opacity} />
              </Mark>
              <text
                x={x + w / 2}
                y={y + rowH / 2 + 5}
                textAnchor="middle"
                fontSize={13}
                fontWeight={600}
                fill={opacity >= 0.7 ? "#ffffff" : INK}
                pointerEvents="none"
              >
                {fmt(it.value)}
              </text>
              {share != null && (
                <text x={W} y={y + rowH / 2 + 4} textAnchor="end">
                  {share}%
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
