// Hand-written SVG line chart: 30-day forecast with a safety-margin band.
import { fmtNum } from "./featureApi.js";

export default function ForecastChart({ part, band = 0, width = 640, height = 260 }) {
  const pad = { top: 16, right: 16, bottom: 28, left: 48 };
  const w = width - pad.left - pad.right;
  const h = height - pad.top - pad.bottom;
  const days = Array.isArray(part.forecast_daily) ? part.forecast_daily : [];
  const n = days.length;
  const label = `30-day demand forecast for ${part.part_name}`;

  if (n === 0) {
    return <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="fc-chart" />;
  }

  const cumulative = [];
  let running = 0;
  for (const v of days) {
    running += v;
    cumulative.push(running);
  }
  const peak = Math.max(...days, 0);
  const yMax = Math.max(peak + band, 1);
  const x = (i) => pad.left + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const y = (v) => pad.top + h - (Math.min(v, yMax) / yMax) * h;

  const upper = days.map((v, i) => `${x(i)},${y(v + band)}`);
  const lower = days.map((v, i) => `${x(i)},${y(Math.max(0, v - band))}`).reverse();
  const line = days.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const gridValues = [0, 1, 2, 3, 4].map((g) => (yMax * g) / 4);
  const xLabels = [...new Set([0, Math.floor((n - 1) / 2), n - 1])];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="fc-chart" preserveAspectRatio="xMidYMid meet">
      {gridValues.map((v) => (
        <g key={`g-${v}`}>
          <line x1={pad.left} x2={pad.left + w} y1={y(v)} y2={y(v)} className="fc-grid" />
          <text x={pad.left - 8} y={y(v) + 4} textAnchor="end" className="fc-axis">
            {fmtNum(v, v < 10 ? 1 : 0)}
          </text>
        </g>
      ))}
      <polygon points={[...upper, ...lower].join(" ")} className="fc-band" />
      <polyline points={line} className="fc-line" fill="none" />
      {days.map((v, i) => (
        <circle key={`d-${i}`} cx={x(i)} cy={y(v)} r={2.5} className="fc-dot">
          <title>{`Day ${i + 1}: ${fmtNum(v, 2)} units (cumulative ${fmtNum(cumulative[i], 1)})`}</title>
        </circle>
      ))}
      {xLabels.map((i) => (
        <text key={`x-${i}`} x={x(i)} y={height - 8} textAnchor="middle" className="fc-axis">
          {`D+${i + 1}`}
        </text>
      ))}
    </svg>
  );
}
