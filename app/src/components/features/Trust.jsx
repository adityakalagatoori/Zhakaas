// Supplier Trust Score. GET /api/v1/features/trust/{supplier_id}
import { useEffect, useState } from "react";
import { describeError, featureGet, isAbort } from "./featureApi.js";
import { Alert, EmptyState, Field, Loading } from "./common.jsx";

const RING = 132;
const STROKE = 12;
const RADIUS = (RING - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const COMPONENTS = [
  ["delivery", "Delivery record"],
  ["stock", "Stock accuracy"],
  ["acceptance", "Offer acceptance"],
  ["verification", "Verification"],
];

function bandClass(level) {
  return ["low", "medium", "high"].includes(level) ? `trust-band-${level}` : "trust-band-low";
}

function Score({ data }) {
  const score = Math.max(0, Math.min(100, Number(data.score) || 0));
  const band = data.band || {};
  const components = data.components || {};
  return (
    <article className="trust-card">
      <div className="trust-head">
        <div className="trust-ring">
          <svg
            viewBox={`0 0 ${RING} ${RING}`}
            className="trust-ring-svg"
            role="img"
            aria-label={`Trust score ${score} out of 100`}
          >
            <circle cx={RING / 2} cy={RING / 2} r={RADIUS} className="trust-ring-track" strokeWidth={STROKE} />
            <circle
              cx={RING / 2}
              cy={RING / 2}
              r={RADIUS}
              className="trust-ring-arc"
              strokeWidth={STROKE}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - score / 100)}
              transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
            />
          </svg>
          <div className="trust-ring-score">{score}</div>
        </div>
        <div className="trust-meta">
          <h3 className="trust-title">Supplier trust</h3>
          <p className="trust-id">{data.supplier_id}</p>
          <p className={`trust-band ${bandClass(band.level)}`}>
            <span className="trust-band-level">{`${band.level || "low"} confidence`}</span>
            <span className="trust-band-range">{` range ${band.low ?? "–"} to ${band.high ?? "–"}`}</span>
            <span className="trust-band-samples">{` from ${band.samples ?? 0} samples`}</span>
          </p>
        </div>
      </div>

      <ul className="trust-reasons">
        {(Array.isArray(data.reasons) ? data.reasons : []).map((r) => <li key={r} className="trust-reason">{r}</li>)}
      </ul>

      <div className="trust-bars">
        {COMPONENTS.map(([key, label]) => {
          const value = Number(components[key] ?? 0);
          const pct = Math.round(value * 100);
          return (
            <div className="trust-bar-row" key={key}>
              <span className="trust-bar-label">{label}</span>
              <span className="trust-bar-track">
                <span className="trust-bar-fill" style={{ width: `${pct}%` }} />
              </span>
              <span className="trust-bar-value">{`${pct}%`}</span>
            </div>
          );
        })}
      </div>
      <p className="trust-foot">{`Scored from history with a neutral prior (${data.version || "v1"}).`}</p>
    </article>
  );
}

export default function Trust() {
  const [input, setInput] = useState("");
  const [request, setRequest] = useState(null); // { id } once submitted
  const [data, setData] = useState(null);
  const [error, setError] = useState(null); // { kind, text }
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!request) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setData(null);
    featureGet("trust", `/${encodeURIComponent(request.id)}`, { signal: controller.signal })
      .then((body) => setData(body))
      .catch((err) => {
        if (isAbort(err)) return;
        if (err && err.status === 404) {
          setError({ kind: "warning", text: `No supplier found for "${request.id}".` });
        } else {
          setError({
            kind: "danger",
            text: describeError(err, "Trust score is unavailable right now. Try again shortly."),
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [request]);

  function onSubmit(e) {
    e.preventDefault();
    const id = input.trim();
    if (!id) {
      setRequest(null);
      setData(null);
      setError(null);
      return;
    }
    setRequest({ id });
  }

  return (
    <section className="card feat-card trust-root" aria-labelledby="trust-title">
      <header className="feat-head">
        <div>
          <h2 id="trust-title">Supplier Trust Score</h2>
          <p className="muted">Score from 0 to 100 built from delivery, stock accuracy, offer acceptance and verification.</p>
        </div>
      </header>

      <form className="feat-form trust-form" onSubmit={onSubmit}>
        <Field label="Supplier ID" htmlFor="trust-input">
          <input
            id="trust-input"
            className="input"
            type="search"
            placeholder="Supplier ID, e.g. S-001"
            maxLength={64}
            autoComplete="off"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={loading}>Check trust</button>
      </form>

      <div className="trust-body" aria-live="polite">
        {loading ? <Loading>Scoring supplier…</Loading> : null}
        {error ? <Alert kind={error.kind} role={error.kind === "danger" ? "alert" : "status"}>{error.text}</Alert> : null}
        {!request && !loading ? (
          <EmptyState title="No supplier checked">Enter a supplier ID to see its trust score.</EmptyState>
        ) : null}
        {data && !loading ? <Score data={data} /> : null}
      </div>
    </section>
  );
}
