// Demand Forecast and Reorder Advisor. GET /api/v1/features/forecast/{factory_id}?service_level=&lead_time_days=&on_hand=
import { useEffect, useState } from "react";
import { describeError, featureGet, isAbort, fmtNum } from "./featureApi.js";
import { EmptyState, Field, Loading, Alert } from "./common.jsx";
import ForecastChart from "./ForecastChart.jsx";

const SERVICE_LEVELS = [90, 95, 99];

function Kpi({ label, value, tone = "" }) {
  return (
    <div className={`kpi fc-kpi ${tone}`.trim()}>
      <span className="kpi-label">{label}</span>
      <strong className="kpi-value">{value}</strong>
    </div>
  );
}

function Detail({ part, data }) {
  const rec = part.recommendation || {};
  const band = (Number(data.z_score) || 0) * (Number(part.daily_stdev) || 0);
  return (
    <section className="fc-detail" aria-label="Selected part">
      <h3>{part.part_name}</h3>
      <p className="fc-advice">{rec.text}</p>
      <dl className="fc-dl">
        <dt>Supplier</dt><dd>{rec.supplier_id || "not assigned yet"}</dd>
        <dt>Hold before</dt><dd>{rec.before_date || "no hold needed"}</dd>
        <dt>Safety stock</dt><dd>{`${fmtNum(part.safety_stock, 1)} ${part.unit}`}</dd>
        <dt>Reorder point</dt><dd>{`${fmtNum(part.reorder_point, 1)} ${part.unit}`}</dd>
        <dt>Daily mean / stdev</dt><dd>{`${fmtNum(part.daily_mean, 2)} / ${fmtNum(part.daily_stdev, 2)}`}</dd>
        <dt>Service level</dt><dd>{`${data.service_level}% (z = ${fmtNum(data.z_score, 4)})`}</dd>
      </dl>
      <ForecastChart part={part} band={band} />
    </section>
  );
}

export default function Forecast() {
  const [factoryInput, setFactoryInput] = useState("F-001");
  const [draft, setDraft] = useState({ serviceLevel: 95, leadTime: 7, onHand: 0 });
  const [query, setQuery] = useState(null); // { factoryId, serviceLevel, leadTime, onHand }
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!query) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    featureGet("forecast", `/${encodeURIComponent(query.factoryId)}`, {
      query: {
        service_level: String(query.serviceLevel),
        lead_time_days: String(query.leadTime),
        on_hand: String(query.onHand),
      },
      signal: controller.signal,
    })
      .then((body) => {
        setData(body);
        const parts = Array.isArray(body.parts) ? body.parts : [];
        setSelected((prev) => (parts.some((p) => p.part_id === prev) ? prev : parts[0] ? parts[0].part_id : null));
      })
      .catch((err) => {
        if (isAbort(err)) return;
        setData(null);
        setError(`Could not load forecast: ${describeError(err, "try again.")}`);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query]);

  function onFactorySubmit(e) {
    e.preventDefault();
    const factoryId = factoryInput.trim();
    if (!factoryId) {
      setError("Enter a factory id to forecast demand.");
      return;
    }
    setQuery({ factoryId, ...draft });
  }

  function onRecalculate(e) {
    e.preventDefault();
    if (!query) return;
    setQuery({ ...query, ...draft });
  }

  const parts = data && Array.isArray(data.parts) ? data.parts : [];
  const part = parts.find((p) => p.part_id === selected) || null;
  const s = (data && data.summary) || {};

  return (
    <section className="card feat-card fc-root" aria-labelledby="fc-title">
      <header className="feat-head">
        <div>
          <h2 id="fc-title">Demand Forecast and Reorder Advisor</h2>
          <p className="muted">Holt linear forecast of the next 30 days from factory request history.</p>
        </div>
      </header>

      <form className="feat-form fc-factory-form" onSubmit={onFactorySubmit}>
        <Field label="Factory ID" htmlFor="fc-factory">
          <input
            id="fc-factory"
            className="input"
            type="text"
            maxLength={128}
            placeholder="Factory id, e.g. F-001"
            value={factoryInput}
            onChange={(e) => setFactoryInput(e.target.value)}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={loading}>Forecast</button>
      </form>

      {query ? (
        <form className="feat-form fc-controls" onSubmit={onRecalculate}>
          <Field label="Service level" htmlFor="fc-service">
            <select
              id="fc-service"
              className="select"
              value={draft.serviceLevel}
              onChange={(e) => setDraft({ ...draft, serviceLevel: Number(e.target.value) })}
            >
              {SERVICE_LEVELS.map((v) => <option key={v} value={v}>{`${v}% service`}</option>)}
            </select>
          </Field>
          <Field label="Lead time (days)" htmlFor="fc-lead">
            <input
              id="fc-lead"
              className="input"
              type="number"
              min="1"
              max="90"
              value={draft.leadTime}
              onChange={(e) => setDraft({ ...draft, leadTime: Number(e.target.value) })}
            />
          </Field>
          <Field label="On hand (per part)" htmlFor="fc-onhand">
            <input
              id="fc-onhand"
              className="input"
              type="number"
              min="0"
              value={draft.onHand}
              onChange={(e) => setDraft({ ...draft, onHand: Number(e.target.value) })}
            />
          </Field>
          <button className="btn" type="submit" disabled={loading}>Recalculate</button>
        </form>
      ) : null}

      {loading ? <Loading>Loading forecast…</Loading> : null}
      {error ? <Alert kind="danger" role="alert">{error}</Alert> : null}
      {data && !loading ? (
        <p className="feat-status" role="status">{`As of ${data.as_of}. Method: ${data.method}.`}</p>
      ) : null}

      {!query && !loading && !error ? (
        <EmptyState title="No forecast loaded">Enter a factory id to forecast demand.</EmptyState>
      ) : null}

      {data && !loading ? (
        parts.length === 0 ? (
          <EmptyState title="Nothing to forecast">
            No request history for this factory yet. Nothing to forecast.
          </EmptyState>
        ) : (
          <>
            <div className="fc-kpis">
              <Kpi label="Parts forecast" value={fmtNum(s.parts_forecast)} />
              <Kpi label="Units next 30 days" value={fmtNum(s.forecast_30d_units)} />
              <Kpi label="Units to hold" value={fmtNum(s.units_to_hold)} tone={s.units_to_hold ? "kpi-warn" : ""} />
              <Kpi label="Parts at risk" value={fmtNum(s.parts_at_risk)} tone={s.parts_at_risk ? "kpi-danger" : ""} />
              <Kpi label="Unmatched requests" value={fmtNum(s.unmatched_requests)} />
            </div>
            <div className="fc-grid-layout">
              <ul className="fc-parts" aria-label="Parts">
                {parts.map((p) => {
                  const active = p.part_id === selected;
                  const hold = p.recommendation ? p.recommendation.hold_units : 0;
                  return (
                    <li
                      key={p.part_id}
                      className={`fc-part${active ? " is-active" : ""}`}
                      tabIndex={0}
                      aria-current={active ? "true" : undefined}
                      onClick={() => setSelected(p.part_id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelected(p.part_id);
                        }
                      }}
                    >
                      <span className="fc-part-name">{p.part_name}</span>
                      <span className="fc-part-meta">{`${fmtNum(p.forecast_30d, 1)} ${p.unit} / 30d`}</span>
                      <span className={`fc-tag${hold > 0 ? "" : " fc-tag-ok"}`}>
                        {hold > 0 ? `hold ${hold}` : "covered"}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {part ? <Detail part={part} data={data} /> : null}
            </div>
          </>
        )
      ) : null}
    </section>
  );
}
