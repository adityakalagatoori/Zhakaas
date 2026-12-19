// Hand-written SVG sparkline with an optional baseline band. No charting library.
const W = 240;
const H = 56;
const PAD = 4;

export default function Sparkline({ values = [], band = null, label = "Trend" }) {
  if (!Array.isArray(values) || values.length < 2) {
    const desc = Array.isArray(values) && values.length === 1
      ? `1 reading, last ${values[0]}`
      : "No readings yet";
    return (
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" preserveAspectRatio="none" className="tlm-spark">
        <title>{label}</title>
        <desc>{desc}</desc>
        <line x1={PAD} y1={H / 2} x2={W - PAD} y2={H / 2} className="tlm-spark-empty" />
      </svg>
    );
  }

  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (band) {
    lo = Math.min(lo, band.centre - band.halfWidth);
    hi = Math.max(hi, band.centre + band.halfWidth);
  }
  const span = hi - lo || 1;
  const x = (i) => PAD + (i * (W - 2 * PAD)) / (values.length - 1);
  const y = (v) => H - PAD - ((v - lo) * (H - 2 * PAD)) / span;
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(" ");
  const last = values.length - 1;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img" preserveAspectRatio="none" className="tlm-spark">
      <title>{label}</title>
      <desc>{`${values.length} readings, last ${values[last]}`}</desc>
      {band ? (
        <rect
          x={PAD}
          y={y(band.centre + band.halfWidth)}
          width={W - 2 * PAD}
          height={Math.max(y(band.centre - band.halfWidth) - y(band.centre + band.halfWidth), 0)}
          className="tlm-spark-band"
        />
      ) : null}
      <path d={d} className="tlm-spark-line" fill="none" />
      <circle cx={x(last)} cy={y(values[last])} r={2.5} className="tlm-spark-dot" />
    </svg>
  );
}
