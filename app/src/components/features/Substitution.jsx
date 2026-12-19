// Substitution Advisor. GET /api/v1/features/substitution/{part_id}?cluster_id=
import { useEffect, useState } from "react";
import { describeError, featureGet, isAbort, fmtNum } from "./featureApi.js";
import { Alert, EmptyState, Field, Loading } from "./common.jsx";

const TIMEOUT_MS = 6000;

const CLUSTERS = [
  { id: "", label: "All clusters" },
  { id: "C-001", label: "MIDC Chakan, Pune" },
  { id: "C-002", label: "MIDC Bhosari, Pune" },
  { id: "C-003", label: "MIHAN, Nagpur" },
];

const RISK = {
  safe: { cls: "ss-risk--safe", label: "Safe to substitute", icon: "✓" },
  check_with_engineer: { cls: "ss-risk--check", label: "Check with engineer", icon: "!" },
  do_not_substitute: { cls: "ss-risk--block", label: "Do not substitute", icon: "✕" },
};

function specLine(spec) {
  const entries = Object.entries(spec || {});
  if (!entries.length) return "No specification recorded";
  return entries
    .map(([k, v]) => `${k.replace(/_mm$/, " mm").replace(/_v$/, " V")}: ${v}`)
    .join(" · ");
}

function Requested({ data }) {
  const part = data.requested || {};
  const scope = data.scope || {};
  const inStock = Boolean(data.exact_in_stock);
  const stock = data.exact_stock || {};
  return (
    <section className="ss-requested">
      <p className="feat-eyebrow">Requested part</p>
      <h3>{part.canonical_name || part.part_id}</h3>
      <p className="muted">{`${part.part_number || "-"} · ${part.category || "other"} · ${specLine(part.spec)}`}</p>
      <div className={`ss-status ${inStock ? "ss-status--ok" : "ss-status--need"}`}>
        {inStock
          ? `In stock: ${fmtNum(stock.total_qty)} units across ${stock.suppliers} supplier(s). No substitute needed.`
          : "Not in stock in this scope. Compatible alternates are listed below."}
      </div>
      <p className="small">{scope.cluster_id ? `Scope: cluster ${scope.cluster_id}` : "Scope: all clusters"}</p>
    </section>
  );
}

function Substitute({ sub, rank }) {
  const risk = RISK[sub.risk] || RISK.do_not_substitute;
  const pct = Math.round((Number(sub.score) || 0) * 100);
  const best = (sub.stock && sub.stock.best_supplier) || {};
  const list = (items, cls) =>
    Array.isArray(items) && items.length ? (
      <ul className={`ss-reasons ${cls}`}>
        {items.map((t) => <li key={t}>{t}</li>)}
      </ul>
    ) : null;
  return (
    <article className={`ss-card ${risk.cls}`} data-part-id={sub.part_id}>
      <header className="ss-card-head">
        <span className="ss-rank">{`#${rank}`}</span>
        <div className="ss-card-id">
          <h4 className="ss-card-name">{sub.canonical_name || sub.part_id}</h4>
          <p className="small">{`${sub.part_number || "-"} · ${sub.part_id}`}</p>
        </div>
        <span className={`ss-badge ${risk.cls}`}>
          <span className="ss-badge-icon" aria-hidden="true">{risk.icon}</span>
          <span>{risk.label}</span>
        </span>
      </header>
      <div className="ss-score" role="img" aria-label={`Compatibility score ${pct} percent`}>
        <div className="ss-score-bar" style={{ width: `${pct}%` }} />
        <span className="ss-score-text">{`${pct}% compatible on critical fields`}</span>
      </div>
      {list(sub.reasons, "ss-reasons--ok")}
      {list(sub.checks, "ss-reasons--check")}
      {list(sub.blockers, "ss-reasons--block")}
      <footer className="ss-card-foot small">
        {`${fmtNum(sub.stock && sub.stock.total_qty)} in stock · ${sub.stock ? sub.stock.suppliers : 0} supplier(s) · best: ${
          best.supplier_name || best.supplier_id || "none"
        } (${fmtNum(best.qty)})`}
      </footer>
    </article>
  );
}

function Results({ data }) {
  const summary = data.summary || {};
  const subs = Array.isArray(data.substitutes) ? data.substitutes : [];
  return (
    <>
      <Requested data={data} />
      {data.needs_substitute ? (
        <>
          <div className="ss-summary">
            {[
              ["safe", "safe"],
              ["check_with_engineer", "check with engineer"],
              ["do_not_substitute", "do not substitute"],
            ].map(([key, label]) => (
              <div key={key} className={`ss-chip ${RISK[key].cls}`}>
                <span className="ss-chip-count">{String(summary[key] || 0)}</span>
                <span className="ss-chip-label">{label}</span>
              </div>
            ))}
          </div>
          {subs.length === 0 ? (
            <EmptyState title="No compatible alternates">
              No compatible alternates are in stock in this scope. Try all clusters, or raise a request for an engineer review.
            </EmptyState>
          ) : (
            <div className="ss-grid">
              {subs.map((sub, i) => <Substitute key={sub.part_id} sub={sub} rank={i + 1} />)}
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

export default function Substitution() {
  const [partInput, setPartInput] = useState("");
  const [clusterId, setClusterId] = useState("");
  const [request, setRequest] = useState(null); // { partId, clusterId } once submitted
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!request) return undefined;
    const controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TIMEOUT_MS);
    setLoading(true);
    setError("");
    setData(null);
    featureGet("substitution", `/${encodeURIComponent(request.partId)}`, {
      query: { cluster_id: request.clusterId },
      signal: controller.signal,
    })
      .then((body) => setData(body))
      .catch((err) => {
        if (timedOut) {
          setError("The lookup timed out. Please try again.");
        } else if (isAbort(err)) {
          return;
        } else if (err && err.status === 404) {
          setError(`No part found with id "${request.partId}".`);
        } else if (err && err.status === 400) {
          setError("That part id is not valid.");
        } else {
          setError(describeError(err, "Lookup failed. Try again."));
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (timedOut || !controller.signal.aborted) setLoading(false);
      });
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request]);

  function onSubmit(e) {
    e.preventDefault();
    const id = partInput.trim();
    if (!id) {
      setRequest(null);
      setData(null);
      setError("");
      return;
    }
    setRequest({ partId: id, clusterId });
  }

  return (
    <section className="card feat-card ss-root" aria-labelledby="ss-title">
      <header className="feat-head">
        <div>
          <h2 id="ss-title">Substitution Advisor</h2>
          <p className="muted">
            When the exact part is not in stock nearby, see which alternates match on bore, OD, width, length,
            section, voltage and thread.
          </p>
        </div>
      </header>

      <form className="feat-form" role="search" onSubmit={onSubmit}>
        <Field label="Part ID" htmlFor="ss-part">
          <input
            id="ss-part"
            className="input"
            type="search"
            name="part_id"
            placeholder="Part id, e.g. P-001"
            maxLength={40}
            autoComplete="off"
            value={partInput}
            onChange={(e) => setPartInput(e.target.value)}
          />
        </Field>
        <Field label="Cluster scope" htmlFor="ss-cluster">
          <select id="ss-cluster" className="select" value={clusterId} onChange={(e) => setClusterId(e.target.value)}>
            {CLUSTERS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </Field>
        <button className="btn btn-primary" type="submit" disabled={loading}>Find alternates</button>
      </form>

      <div className="ss-output" aria-live="polite">
        {loading ? <Loading>Checking stock and specifications…</Loading> : null}
        {error ? <Alert kind="danger" role="alert">{error}</Alert> : null}
        {!request && !loading ? (
          <EmptyState title="Enter a part ID">Enter a part id to look up alternates.</EmptyState>
        ) : null}
        {data && !loading ? <Results data={data} /> : null}
      </div>
    </section>
  );
}
