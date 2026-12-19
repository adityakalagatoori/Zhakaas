import { fmtHours, fmtInr, fmtNum } from "../../lib/format.js";
import Sparkline from "../charts/Sparkline.jsx";
import { PALETTE } from "../charts/chartUtils.js";

const TILES = [
  {
    id: "open",
    label: "Open requests",
    value: (k) => fmtNum(k.open),
    sub: (k) => `all time, of ${fmtNum(k.requestsTotal)} requests`,
    spark: "created",
    tone: "violet",
    sparkColor: PALETTE[0],
  },
  {
    id: "held",
    label: "Held",
    value: (k) => fmtNum(k.held),
    sub: () => "supplier hold active, all time",
    tone: "amber",
  },
  {
    id: "delivered",
    label: "Delivered today",
    value: (k) => fmtNum(k.deliveredToday),
    sub: (k, ctx) => `on ${ctx.today}, the latest activity day`,
    spark: "delivered",
    tone: "violet",
    sparkColor: PALETTE[1],
  },
  {
    id: "median",
    label: "Median request to delivery",
    value: (k) => fmtHours(k.medianHours),
    sub: () => "hours, delivered requests, all time",
    tone: "muted",
  },
  {
    id: "match",
    label: "Match rate",
    value: (k) => (k.matchRate == null ? "–" : fmtNum(k.matchRate * 100, 1) + "%"),
    sub: () => "requests with a catalogue part, all time",
    tone: "violet",
  },
  {
    id: "inr",
    label: "Downtime avoided",
    value: (k) => fmtInr(k.inrAvoided),
    sub: (k) =>
      k.hoursAvoided == null
        ? "–"
        : `${fmtNum(k.hoursAvoided, 0)} line-hours vs ${fmtNum(k.baselineHours, 0)} h baseline`,
    tone: "violet",
  },
  {
    id: "stale",
    label: "Stale listings",
    value: (k) => fmtNum(k.stale),
    sub: () => "past expiry, need refresh",
    tone: "red",
  },
];

export default function KpiTiles({ kpis, today }) {
  const ctx = { today };
  return (
    <div className="ops-kpi-grid">
      {TILES.map((t) => (
        <article key={t.id} className={`ops-kpi tone-${t.tone}`} aria-labelledby={`kpi-${t.id}-label`}>
          <p className="ops-kpi-label" id={`kpi-${t.id}-label`}>
            {t.label}
          </p>
          <p className="ops-kpi-value" title={t.value(kpis)}>
            {t.value(kpis)}
          </p>
          <p className="ops-kpi-sub">{t.sub(kpis, ctx)}</p>
          {t.spark && (
            <div className="ops-kpi-spark">
              <Sparkline
                title={t.label}
                color={t.sparkColor}
                values={t.spark === "created" ? kpis.createdDaily : kpis.deliveredDaily}
              />
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
