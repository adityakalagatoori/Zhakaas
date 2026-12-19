import { fmtHms, fmtRupees, parseLocalInput } from "../../lib/portalFormat.js";

/** Time down, cost so far and cost per hour, from the stop time and the factory's hourly rate. */
export default function DowntimeKpis({ stoppedAt, rate, now }) {
  const start = parseLocalInput(stoppedAt);
  const ms = start === null ? null : Math.max(0, now - start);
  const elapsed = ms === null ? "—" : fmtHms(ms);
  const cost = ms === null || rate === null ? "—" : fmtRupees((ms / 3600000) * rate);
  const perHour = rate === null ? "—" : `${fmtRupees(rate)}/hr`;

  return (
    <>
      <div id="downtime-kpis" className="kpi-grid" aria-live="off">
        <div className="kpi">
          <span className="kpi-label">Time down [बंद रहने का समय]</span>
          <strong id="kpi-elapsed" className="kpi-value">{elapsed}</strong>
        </div>
        <div className="kpi kpi-danger">
          <span className="kpi-label">Cost so far [अब तक नुकसान]</span>
          <strong id="kpi-cost" className="kpi-value">{cost}</strong>
        </div>
        <div className="kpi">
          <span className="kpi-label">Cost per hour [प्रति घंटा नुकसान]</span>
          <strong id="kpi-rate" className="kpi-value">{perHour}</strong>
        </div>
      </div>
      <p className="muted-note">Cost is an estimate from your factory's downtime rate. <span lang="hi">[यह अनुमान है, फैक्ट्री की दर से]</span></p>
    </>
  );
}
