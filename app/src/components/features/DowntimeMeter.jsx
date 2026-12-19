// Live Downtime Cost Meter. GET /api/v1/features/downtime/{factory_id}?stopped_at=&target_hours=
// The server sends the rate and stop time; the rupee counter ticks locally every second and
// re-syncs from the server every 60 seconds.
import { useEffect, useState } from "react";
import { describeError, featureGet, isAbort } from "./featureApi.js";
import { Alert, EmptyState, Field } from "./common.jsx";

const SYNC_MS = 60000;
const TICK_MS = 1000;
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inrPrecise = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function localInputValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function DowntimeMeter() {
  const [form, setForm] = useState(() => ({
    factoryId: "F-001",
    stoppedAt: localInputValue(new Date(Date.now() - 2 * 3600 * 1000)),
    targetHours: "4",
  }));
  const [query, setQuery] = useState(form);
  const [snapshot, setSnapshot] = useState(null);
  const [anchorMs, setAnchorMs] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [syncTick, setSyncTick] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setSyncTick((t) => t + 1), SYNC_MS);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const factoryId = query.factoryId.trim();
    if (!factoryId) {
      setSnapshot(null);
      setError("Enter a factory ID.");
      return undefined;
    }
    const params = {};
    if (query.stoppedAt) {
      const d = new Date(query.stoppedAt);
      if (Number.isNaN(d.getTime())) {
        setSnapshot(null);
        setError("Stop time is not a valid date.");
        return undefined;
      }
      params.stopped_at = d.toISOString();
    }
    const target = parseFloat(query.targetHours);
    if (Number.isFinite(target)) params.target_hours = String(target);

    const controller = new AbortController();
    setLoading(true);
    setError("");
    featureGet("downtime", `/${encodeURIComponent(factoryId)}`, { query: params, signal: controller.signal })
      .then((body) => {
        setSnapshot(body);
        setAnchorMs(Date.now());
      })
      .catch((err) => {
        if (isAbort(err)) return;
        setSnapshot(null);
        setError(describeError(err, "Could not load the meter."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, syncTick]);

  let view = null;
  if (snapshot) {
    const elapsed = snapshot.running ? snapshot.elapsed_hours + (now - anchorMs) / 3600000 : 0;
    const rate = Number(snapshot.rate_per_hour_inr) || 0;
    const restock = Number(snapshot.restock_hours) || 0;
    const target = Number(snapshot.target_hours) || 0;
    const projectedHours = Math.max(elapsed, restock);
    const targetHours = Math.max(elapsed, target);
    const projected = projectedHours * rate;
    const targetCost = targetHours * rate;
    view = {
      elapsed,
      rate,
      restock,
      targetHours,
      projected,
      targetCost,
      saving: Math.max(0, projected - targetCost),
      pct: projectedHours > 0 ? Math.min(100, (elapsed / projectedHours) * 100) : 0,
    };
  }

  return (
    <section className="card feat-card dm" aria-labelledby="dm-title">
      <header className="feat-head">
        <div>
          <p className="feat-eyebrow">Live downtime</p>
          <h2 id="dm-title">Downtime Cost Meter</h2>
        </div>
        <span className={`dm-live${snapshot && snapshot.running ? " is-running" : ""}`} aria-live="polite">
          {snapshot && snapshot.running ? "Running" : "Idle"}
        </span>
      </header>

      <form
        className="feat-form"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery({ ...form });
        }}
      >
        <Field label="Factory ID" htmlFor="dm-factory">
          <input
            id="dm-factory"
            className="input"
            type="text"
            maxLength={64}
            required
            value={form.factoryId}
            onChange={(e) => setForm({ ...form, factoryId: e.target.value })}
          />
        </Field>
        <Field label="Line stopped at (local time)" htmlFor="dm-stopped">
          <input
            id="dm-stopped"
            className="input"
            type="datetime-local"
            value={form.stoppedAt}
            onChange={(e) => setForm({ ...form, stoppedAt: e.target.value })}
          />
        </Field>
        <Field label="Target window (hours)" htmlFor="dm-target">
          <input
            id="dm-target"
            className="input"
            type="number"
            min="0"
            max="168"
            step="0.5"
            value={form.targetHours}
            onChange={(e) => setForm({ ...form, targetHours: e.target.value })}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={loading}>
          {loading ? "Loading…" : "Start meter"}
        </button>
      </form>

      {error ? <Alert kind="danger" role="alert">{error}</Alert> : null}

      {!snapshot && !error && !loading ? (
        <EmptyState title="No meter yet">Pick when the line stopped, then start the meter.</EmptyState>
      ) : null}

      {view ? (
        <>
          <div className="dm-hero">
            <p className="dm-label">Cost so far</p>
            <p className="dm-counter" aria-live="off">{inrPrecise.format(view.elapsed * view.rate)}</p>
          </div>

          <dl className="dm-grid">
            <div className="kpi">
              <dt className="kpi-label">Cost per minute</dt>
              <dd className="dm-stat">{`${inrPrecise.format(view.rate / 60)} / min`}</dd>
            </div>
            <div className="kpi">
              <dt className="kpi-label">Projected to restock</dt>
              <dd className="dm-stat">{`${inr.format(view.projected)} in ${view.restock.toFixed(1)} h`}</dd>
            </div>
            <div className="kpi">
              <dt className="kpi-label">If part arrives in target</dt>
              <dd className="dm-stat">{`${inr.format(view.targetCost)} in ${view.targetHours.toFixed(1)} h`}</dd>
            </div>
            <div className="kpi">
              <dt className="kpi-label">Saving vs projected</dt>
              <dd className="dm-stat">{inr.format(view.saving)}</dd>
            </div>
          </dl>

          <div
            className="dm-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(view.pct)}
            aria-label="Elapsed time as a share of projected restock time"
          >
            <div className="dm-bar-fill" style={{ width: `${view.pct.toFixed(1)}%` }} />
          </div>
          <p className="feat-status">
            {snapshot.running
              ? `${view.elapsed.toFixed(2)} h down. Restock expected at ${view.restock.toFixed(1)} h (${
                snapshot.restock_source === "history" ? "median of delivered requests" : "baseline estimate"
              }).`
              : "No stop time set. Pick when the line stopped to start the meter."}
          </p>
        </>
      ) : null}
    </section>
  );
}
