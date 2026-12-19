// Consolidated Pickup Planner. POST /api/v1/features/route/plan
import { useState } from "react";
import { describeError, featurePost, fmtNum, numberOrNull } from "./featureApi.js";
import { Alert, EmptyState, Field } from "./common.jsx";
import RouteMap from "./RouteMap.jsx";

const KINDS = ["dealer", "factory", "repair_shop"];

let keySeq = 0;
const newStop = (fields = {}) => ({
  key: ++keySeq,
  supplier_id: "",
  lat: "",
  lng: "",
  kind: "dealer",
  dispatch_hours: "0",
  ...fields,
});

const INITIAL_STOPS = [
  newStop({ supplier_id: "S-01", lat: "18.8", lng: "73.9" }),
  newStop({ supplier_id: "S-02", lat: "18.7", lng: "73.8", kind: "repair_shop", dispatch_hours: "1" }),
  newStop({ supplier_id: "S-03", lat: "18.77", lng: "73.87" }),
];

export default function PickupRoute() {
  const [factory, setFactory] = useState({ lat: "18.76", lng: "73.86" });
  const [stops, setStops] = useState(INITIAL_STOPS);
  const [planning, setPlanning] = useState(false);
  const [status, setStatus] = useState({ text: "", error: false });
  const [result, setResult] = useState(null);

  const updateStop = (key, field, value) =>
    setStops((list) => list.map((s) => (s.key === key ? { ...s, [field]: value } : s)));

  async function onPlan(e) {
    e.preventDefault();
    const body = {
      factory: { lat: numberOrNull(factory.lat), lng: numberOrNull(factory.lng) },
      stops: stops.map((s) => ({
        supplier_id: s.supplier_id.trim(),
        lat: numberOrNull(s.lat),
        lng: numberOrNull(s.lng),
        kind: s.kind,
        dispatch_hours: numberOrNull(s.dispatch_hours) ?? 0,
      })),
    };
    setPlanning(true);
    setStatus({ text: "Planning route…", error: false });
    try {
      const out = await featurePost("route", "/plan", body);
      const skipped = Array.isArray(out.skipped) ? out.skipped : [];
      setStatus({
        text: skipped.length
          ? `Planned. ${skipped.length} stop(s) skipped: ${skipped.map((s) => s.supplier_id || "(no id)").join(", ")}.`
          : "Planned.",
        error: false,
      });
      setResult(out);
    } catch (err) {
      setResult(null);
      setStatus({ text: describeError(err, "Could not plan the route. Check the coordinates and try again."), error: true });
    } finally {
      setPlanning(false);
    }
  }

  const hasStops = result && Array.isArray(result.stops) && result.stops.length > 0;

  return (
    <section className="card feat-card pickup-route" aria-labelledby="pr-title">
      <header className="feat-head">
        <div>
          <h2 id="pr-title">Consolidated Pickup Planner</h2>
          <p className="muted">One trip, every supplier, back to the factory. Shortest time first.</p>
        </div>
      </header>

      <form className="pr-form" onSubmit={onPlan} noValidate>
        <fieldset className="pr-factory-fields">
          <legend>Factory (start and return point)</legend>
          <div className="feat-form">
            <Field label="Latitude" htmlFor="pr-flat">
              <input id="pr-flat" className="input" type="number" step="0.00001" value={factory.lat}
                onChange={(e) => setFactory({ ...factory, lat: e.target.value })} />
            </Field>
            <Field label="Longitude" htmlFor="pr-flng">
              <input id="pr-flng" className="input" type="number" step="0.00001" value={factory.lng}
                onChange={(e) => setFactory({ ...factory, lng: e.target.value })} />
            </Field>
          </div>
        </fieldset>

        <fieldset className="pr-stops">
          <legend>Suppliers to visit</legend>
          <div className="pr-list" role="list">
            {stops.map((s, index) => (
              <div className="pr-row" key={s.key} role="listitem">
                <input className="input" type="text" maxLength={64} placeholder="Supplier ID"
                  aria-label={`Supplier ID for stop ${index + 1}`} value={s.supplier_id}
                  onChange={(e) => updateStop(s.key, "supplier_id", e.target.value)} />
                <input className="input" type="number" step="0.00001" placeholder="Lat"
                  aria-label={`Latitude for stop ${index + 1}`} value={s.lat}
                  onChange={(e) => updateStop(s.key, "lat", e.target.value)} />
                <input className="input" type="number" step="0.00001" placeholder="Lng"
                  aria-label={`Longitude for stop ${index + 1}`} value={s.lng}
                  onChange={(e) => updateStop(s.key, "lng", e.target.value)} />
                <select className="select" aria-label={`Supplier kind for stop ${index + 1}`} value={s.kind}
                  onChange={(e) => updateStop(s.key, "kind", e.target.value)}>
                  {KINDS.map((k) => <option key={k} value={k}>{k.replace("_", " ")}</option>)}
                </select>
                <input className="input" type="number" min="0" max="72" step="0.5" placeholder="Pickup h"
                  aria-label={`Dispatch hours for stop ${index + 1}`} value={s.dispatch_hours}
                  onChange={(e) => updateStop(s.key, "dispatch_hours", e.target.value)} />
                <button type="button" className="btn btn-sm" aria-label={`Remove stop ${index + 1}`}
                  onClick={() => setStops((list) => list.filter((x) => x.key !== s.key))}>
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => setStops((list) => [...list, newStop({ supplier_id: `S-${String(list.length + 1).padStart(2, "0")}` })])}>
            + Add supplier
          </button>
        </fieldset>

        <button className="btn btn-primary" type="submit" disabled={planning}>Plan pickup route</button>
      </form>

      {status.error ? (
        <Alert kind="danger" role="alert">{status.text}</Alert>
      ) : (
        <p className="feat-status" role="status" aria-live="polite">{status.text}</p>
      )}

      {result ? (
        <>
          <div className="pr-summary">
            {[
              ["Total distance", `${fmtNum(result.total_km, 1)} km`],
              ["Total time", `${fmtNum(result.total_minutes)} min`],
              ["Saved vs separate trips", `${fmtNum(result.saving_km, 1)} km (${fmtNum(result.saving_pct, 1)}%)`],
              ["Time saved", `${fmtNum(result.saving_minutes)} min`],
            ].map(([label, value]) => (
              <div className="pr-tile kpi" key={label}>
                <span className="kpi-label">{label}</span>
                <strong className="kpi-value pr-tile-value">{value}</strong>
              </div>
            ))}
          </div>

          {hasStops ? (
            <>
              <div className="pr-canvas-wrap"><RouteMap route={result} /></div>
              <div className="table-wrap">
                <table className="table pr-table">
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">Supplier</th>
                      <th scope="col" className="num">Leg km</th>
                      <th scope="col" className="num">Leg min</th>
                      <th scope="col" className="num">Cum. km</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.stops.map((s, i) => (
                      <tr key={`${s.supplier_id}-${i}`}>
                        <td data-label="#">{i + 1}</td>
                        <td data-label="Supplier">{s.supplier_id}</td>
                        <td data-label="Leg km" className="num">{fmtNum(s.leg_km, 2)}</td>
                        <td data-label="Leg min" className="num">{fmtNum(s.leg_minutes)}</td>
                        <td data-label="Cum. km" className="num">{fmtNum(s.cumulative_km, 2)}</td>
                      </tr>
                    ))}
                    <tr>
                      <td data-label="#">–</td>
                      <td data-label="Supplier">Return to factory</td>
                      <td data-label="Leg km" className="num">{fmtNum(result.return_leg_km, 2)}</td>
                      <td data-label="Leg min" className="num">{fmtNum(result.return_leg_minutes)}</td>
                      <td data-label="Cum. km" className="num">{fmtNum(result.total_km, 2)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <EmptyState title="Nothing to route">
              No stops yet. The factory is the only point, so there is nothing to route.
            </EmptyState>
          )}
        </>
      ) : null}
    </section>
  );
}
