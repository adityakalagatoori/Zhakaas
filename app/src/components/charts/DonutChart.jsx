import { useId } from "react";
import { PALETTE, fmt, isNum } from "./chartUtils.js";
import EmptyChart from "./EmptyChart.jsx";
import Legend from "./Legend.jsx";
import Mark from "./Mark.jsx";

// items: [{ label, value, color? }]; centerValue/centerLabel label the hole.
export default function DonutChart({ items = [], title = "Donut chart", desc, centerValue, centerLabel, emptyText }) {
  const id = useId();
  const data = items.filter((it) => it && isNum(it.value) && it.value > 0);
  const total = data.reduce((a, it) => a + it.value, 0);
  if (!data.length || total <= 0) return <EmptyChart text={emptyText} />;

  const W = 260;
  const cx = 130;
  const cy = 130;
  const r = 86;
  const sw = 26;
  const C = 2 * Math.PI * r;

  let cum = 0;
  const segments = data.map((it, i) => {
    const len = (it.value / total) * C;
    const seg = {
      label: it.label,
      value: it.value,
      len,
      offset: cum,
      color: it.color || PALETTE[i % PALETTE.length],
      pct: Math.round((it.value / total) * 100),
    };
    cum += len;
    return seg;
  });
  const description =
    desc ||
    `Donut chart of ${fmt(total)} total. ` +
      segments.map((s) => `${s.label} ${fmt(s.value)} (${s.pct}%)`).join(", ") +
      ".";

  return (
    <div className="chart chart-donut">
      <svg viewBox={`0 0 ${W} ${W}`} className="chart-svg" role="img" aria-labelledby={`${id}-t ${id}-d`} focusable="false">
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="#efe9ff" strokeWidth={sw} />
        {segments.map((s, i) => (
          <Mark key={i} label={`${s.label}: ${fmt(s.value)} (${s.pct}%)`}>
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={sw}
              strokeDasharray={`${s.len.toFixed(2)} ${(C - s.len).toFixed(2)}`}
              strokeDashoffset={(-s.offset).toFixed(2)}
              transform={`rotate(-90 ${cx} ${cy})`}
            />
          </Mark>
        ))}
        <text x={cx} y={cy + 2} textAnchor="middle" fontSize={26} className="chart-ink chart-strong">
          {fmt(centerValue ?? total)}
        </text>
        {centerLabel && (
          <text x={cx} y={cy + 22} textAnchor="middle" fontSize={12}>
            {centerLabel}
          </text>
        )}
      </svg>
      <Legend
        vertical
        items={segments.map((s) => ({ color: s.color, text: `${s.label} · ${fmt(s.value)} (${s.pct}%)` }))}
      />
    </div>
  );
}
