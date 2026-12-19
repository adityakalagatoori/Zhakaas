import { PALETTE, fmt, isNum } from "./chartUtils.js";
import Mark from "./Mark.jsx";

// A small trend line for KPI tiles. values: number[] (oldest first).
export default function Sparkline({ values = [], title = "Trend", color = PALETTE[0], width = 160, height = 34 }) {
  const vals = values.map((v) => (isNum(v) ? v : 0));
  if (vals.length < 2) return <div className="chart-empty chart-empty-small">—</div>;

  const p = 2;
  const W = width;
  const H = height;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const X = (i) => p + (i * (W - 2 * p)) / (vals.length - 1);
  const Y = (v) => H - p - ((v - min) / span) * (H - 2 * p);
  const last = vals[vals.length - 1];
  const pts = vals.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`);
  const area = `M${X(0)},${H - p} L${pts.join(" L")} L${X(vals.length - 1)},${H - p} Z`;

  return (
    <div className="chart chart-spark">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" focusable="false" preserveAspectRatio="none">
        <title>{title}</title>
        <desc>{`${title}: ${vals.length} points, from ${fmt(vals[0])} to ${fmt(last)}, range ${fmt(min)} to ${fmt(max)}.`}</desc>
        <path d={area} fill={color} fillOpacity={0.14} stroke="none" />
        <path d={"M" + pts.join(" L")} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={X(vals.length - 1)} cy={Y(last)} r={2.8} fill={color} />
        <Mark label={`${title}: latest ${fmt(last)}, range ${fmt(min)} to ${fmt(max)}`}>
          <rect x={0} y={0} width={W} height={H} fill="transparent" />
        </Mark>
      </svg>
    </div>
  );
}
