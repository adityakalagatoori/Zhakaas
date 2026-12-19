import { useEffect, useRef, useState } from "react";
import { ApiError, get, isNetworkError, post } from "../../lib/api.js";
import { URGENCY_LABEL } from "../../lib/labels.js";
import { asArray, fmtCountdown } from "../../lib/portalFormat.js";
import { useNow } from "../../lib/hooks.js";
import { Alert } from "../Form.jsx";

const URGENCY_RANK = { line_down: 0, critical: 1, planned: 2 };
const URGENCY_CLASS = { line_down: "sp-badge-urgency-line_down", critical: "sp-badge-urgency-critical", planned: "sp-badge-urgency-planned" };

/** Open requests that match this supplier's stock. Accept, decline or report that dispatch is not possible. */
export default function IncomingRequests({ hidden, supplierId, onCount }) {
  const [rows, setRows] = useState([]);
  const [state, setState] = useState("idle"); // idle | loading | ok | error
  const [error, setError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);

  // Load when the tab opens, and again when the tab comes back into view.
  useEffect(() => {
    if (hidden || !supplierId) return undefined;
    let cancelled = false;
    setState("loading");
    setError(null);
    Promise.all([
      get("/requests", { query: { supplier_id: supplierId, status: "matched" } }),
      get("/requests", { query: { supplier_id: supplierId, status: "held" } }),
    ])
      .then(([matched, held]) => {
        if (cancelled) return;
        const byId = new Map();
        for (const r of [...asArray(matched, ["requests", "items"]), ...asArray(held, ["requests", "items"])]) {
          if (r && r.id) byId.set(r.id, r);
        }
        setRows([...byId.values()]);
        setState("ok");
      })
      .catch((err) => {
        if (cancelled) return;
        setRows([]);
        setState("error");
        setError(err?.message || "Could not load requests. [अनुरोध लोड नहीं हुए]");
      });
    return () => { cancelled = true; };
  }, [hidden, supplierId, reloadTick]);

  useEffect(() => {
    if (state === "ok") onCount?.(rows.length);
  }, [rows, state, onCount]);

  // A hold that runs out refreshes the queue once, so the card goes away.
  const expiredRef = useRef(new Set());
  const now = useNow(1000);
  const sorted = rows
    .slice()
    .sort((a, b) => (URGENCY_RANK[a.urgency] ?? 9) - (URGENCY_RANK[b.urgency] ?? 9));

  useEffect(() => {
    for (const r of sorted) {
      if (r.status !== "held" || !r.hold_expires_at) continue;
      const end = Date.parse(r.hold_expires_at);
      if (Number.isFinite(end) && end - now <= 0 && !expiredRef.current.has(r.id)) {
        expiredRef.current.add(r.id);
        setNotice({ tone: "warning", text: "A hold ran out. Refreshing your queue. [रोक का समय खत्म — सूची ताज़ा हो रही है]" });
        setReloadTick((t) => t + 1);
      }
    }
  }, [now, sorted]);

  useEffect(() => {
    if (hidden) return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") setReloadTick((t) => t + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [hidden]);

  async function transition(r, action) {
    const map = {
      accept: { to: r.status === "held" ? "accepted" : "held", note: "accepted by supplier" },
      decline: { to: "open", note: "declined by supplier" },
      cannot: { to: "dispatch_failed", note: "supplier cannot dispatch" },
    }[action];
    if (action === "cannot" && !window.confirm("Mark this request as not dispatchable? It will go to the next supplier.")) return;
    setBusyId(r.id);
    setNotice(null);
    try {
      await post(`/requests/${encodeURIComponent(r.id)}/transition`, {
        to: map.to,
        actor: supplierId,
        note: map.note,
      });
      setNotice({ tone: "success", text: `Request ${r.id} updated. [अनुरोध अपडेट हुआ]` });
      setReloadTick((t) => t + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setNotice({ tone: "warning", text: `This request changed while you were looking at it (${err.message}). It has been reloaded. [अनुरोध बदल चुका है — ताज़ा किया गया]` });
        setReloadTick((t) => t + 1);
      } else if (isNetworkError(err)) {
        setNotice({ tone: "danger", text: "Cannot reach SpareSetu right now. Actions are unavailable until it is back. [कनेक्शन नहीं]" });
      } else {
        setNotice({ tone: "danger", text: err?.message || "Could not update this request. [अपडेट नहीं हुआ]" });
      }
    } finally {
      setBusyId(null);
    }
  }

  if (hidden) return <section id="screen-requests" hidden aria-labelledby="tab-requests" />;

  return (
    <section id="screen-requests" aria-labelledby="tab-requests">
      <div className="section-head">
        <h2>Nearby open requests</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReloadTick((t) => t + 1)} disabled={state === "loading"}>
          Refresh
        </button>
      </div>
      <p className="muted">Holds expire automatically. When a hold runs out, the request moves to the next supplier.</p>

      <Alert tone={notice?.tone} role="status">{notice?.text}</Alert>
      <Alert tone="danger" role="alert">{state === "error" ? error : null}</Alert>
      {state === "loading" ? <div className="skeleton skeleton-card" aria-hidden="true" /> : null}

      {state === "ok" && sorted.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-text">No open requests match your stock right now. [अभी आपके स्टॉक से मेल खाते अनुरोध नहीं हैं]</p>
        </div>
      ) : null}

      <div className="card-grid" aria-live="polite">
        {sorted.map((r) => (
          <RequestCard key={r.id} r={r} busy={busyId === r.id} onAction={(action) => transition(r, action)} now={now} />
        ))}
      </div>
    </section>
  );
}

function RequestCard({ r, busy, onAction, now }) {
  const offer = Array.isArray(r.offers) ? r.offers[0] : null;
  const distance = offer?.distance_km ?? r.distance_km;
  const isHeld = r.status === "held";
  const holdEnd = r.hold_expires_at ? Date.parse(r.hold_expires_at) : NaN;
  const countdown = Number.isFinite(holdEnd) ? fmtCountdown(holdEnd - now) : "No hold yet";

  return (
    <article className="card" data-request-id={r.id} data-status={r.status}>
      <header className="section-head">
        <h3>{r.part_query || r.part_id || "Unnamed part"}</h3>
        <span className={`sp-badge ${URGENCY_CLASS[r.urgency] || "sp-badge-muted"}`}>{URGENCY_LABEL[r.urgency] || r.urgency || "Unknown"}</span>
      </header>
      <dl className="stat-grid">
        <div><dt>Qty needed</dt><dd>{r.qty_needed ?? "—"}</dd></div>
        <div><dt>Distance</dt><dd>{Number.isFinite(Number(distance)) && distance !== null && distance !== undefined ? `${Number(distance).toFixed(1)} km` : "—"}</dd></div>
        <div><dt>Status</dt><dd>{r.status}</dd></div>
        <div><dt>Hold ends in</dt><dd><span className="countdown">{countdown}</span></dd></div>
      </dl>
      <div className="request-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onAction("accept")}>
          {isHeld ? "Confirm accept" : "Accept (take hold)"}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onAction("decline")}>Decline</button>
        <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => onAction("cannot")}>Cannot dispatch</button>
      </div>
    </article>
  );
}
