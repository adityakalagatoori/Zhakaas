import { useId } from "react";
import { GRID, PALETTE, fmt, isNum, niceMax } from "./chartUtils.js";
import EmptyChart from "./EmptyChart.jsx";
import Legend from "./Legend.jsx";
import Mark from "./Mark.jsx";

// labels: string[]; series: [{ name, values: number[], color? }]
export default function LineChart({ labels = [], series = [], title = "Line chart", desc, emptyText, height = 240 }) {
  const id = useId();
  const usable = series.filter((s) => s && Array.isArray(s.values) && s.values.length);
  const all = usable.flatMap((s) => s.values.filter(isNum));
  if (!labels.length || !all.some((v) => v > 0)) return <EmptyChart text={emptyText} />;

  const W = 640;
  const H = height;
  const m = { l: 48, r: 16, t: 16, b: 30 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const n = labels.length;
  const maxV = niceMax(Math.max(...all));
  const X = (i) => m.l + (n > 1 ? (i * iw) / (n - 1) : iw / 2);
  const Y = (v) => m.t + ih * (1 - v / maxV);
  const colorOf = (s, si) => s.color || PALETTE[si % PALETTE.length];

  const description =
    desc ||
    usable
      .map((s) => `${s.name}: peak ${fmt(Math.max(...s.values))}, total ${fmt(s.values.reduce((a, b) => a + (b || 0), 0))}`)
      .join(". ") + `. Period ${labels[0]} to ${labels[n - 1]}.`;
  const step = Math.max(1, Math.ceil(n / 7));

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-labelledby={`${id}-t ${id}-d`} focusable="false">
        <title id={`${id}-t`}>{title}</title>
        <desc id={`${id}-d`}>{description}</desc>
        {[0, 1, 2, 3, 4].map((k) => {
          const yv = (maxV * k) / 4;
          return (
            <g key={k}>
              <line x1={m.l} x2={W - m.r} y1={Y(yv)} y2={Y(yv)} stroke={GRID} strokeWidth={1} />
              <text x={m.l - 8} y={Y(yv) + 4} textAnchor="end">
                {fmt(yv)}
              </text>
            </g>
          );
        })}
        {labels.map((label, i) =>
          i % step === 0 ? (
            <text key={i} x={X(i)} y={H - 8} textAnchor="middle">
              {label}
            </text>
          ) : null
        )}
        {usable.map((s, si) => {
          const color = colorOf(s, si);
          const pts = s.values.map((v, j) => `${X(j)},${Y(isNum(v) ? v : 0)}`);
          return (
            <g key={s.name}>
              <path
                d={"M" + pts.join(" L")}
                fill="none"
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {s.values.map((raw, j) => {
                const v = isNum(raw) ? raw : 0;
                return (
                  <g key={j}>
                    <circle cx={X(j)} cy={Y(v)} r={3} fill={color} pointerEvents="none" />
                    <Mark label={`${labels[j]} · ${s.name}: ${fmt(v)}`}>
                      <circle cx={X(j)} cy={Y(v)} r={10} fill="transparent" />
                    </Mark>
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      {usable.length > 1 && <Legend items={usable.map((s, si) => ({ color: colorOf(s, si), text: s.name }))} />}
    </div>
  );
}
