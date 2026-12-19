import { useEffect, useState } from "react";
import { get, post } from "../../lib/api.js";
import {
  NO_CANCEL, OFFER_LABEL, SIDE_DISPLAY, SIDE_NOTE, STATUS_LABEL, STEPS, TERMINAL, URGENCY_LABEL,
} from "../../lib/labels.js";
import { compareOffers, fmtHms, fmtNum, fmtRupees, fmtTime, timeOf } from "../../lib/portalFormat.js";
import { useNow } from "../../lib/hooks.js";
import { Alert, Badge, Field } from "../Form.jsx";

const POLL_MS = 5000; // refresh interval while a request is still open
const REQUEST_ID_RE = /^R-[A-Za-z0-9-]{1,40}$/i;

/** Live tracker: loads GET /requests/{id}, polls until the request is terminal, and can cancel it. */
export default function RequestTracker({ hidden, target, factoryId, supplierNames, onOpen, onChanged }) {
  const [lookupText, setLookupText] = useState("");
  const [lookupError, setLookupError] = useState(null);
  const [req, setReq] = useState(null);
  const [loadState, setLoadState] = useState("idle"); // idle | loading | ok | notfound | error
  const [loadError, setLoadError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [cancelNotice, setCancelNotice] = useState(null);

  const targetId = target?.id || null;

  useEffect(() => {
    if (hidden || !targetId) return undefined;
    let cancelled = false;
    let timer = null;

    const load = async (quiet) => {
      if (!quiet) {
        setLoadState("loading");
        setLoadError(null);
        setReq((prev) => (prev && prev.id === targetId ? prev : null));
      }
      try {
        const body = await get(`/requests/${encodeURIComponent(targetId)}`);
        if (cancelled) return;
        setReq(body);
        setLoadState("ok");
        setLoadError(null);
        if (!TERMINAL.includes(body.status)) timer = setTimeout(() => load(true), POLL_MS);
      } catch (err) {
        if (cancelled) return;
        if (err?.status === 404) {
          setReq(null);
          setLoadState("notfound");
          return;
        }
        setLoadState("error");
        setLoadError(err?.message || "Could not load this request. [अनुरोध लोड नहीं हुआ]");
        timer = setTimeout(() => load(true), POLL_MS);
      }
    };

    load(false);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [target, targetId, hidden, reloadTick]);

  // A new open (from the form, history or the lookup box) clears the cancel notice.
  useEffect(() => { setCancelNotice(null); }, [target]);

  function submitLookup(e) {
    e.preventDefault();
    const id = lookupText.trim();
    if (!REQUEST_ID_RE.test(id)) {
      setLookupError("Enter a request ID like R-000123. [अनुरोध नंबर जैसे R-000123 लिखें]");
      return;
    }
    setLookupError(null);
    onOpen?.(id);
  }

  async function cancelRequest() {
    if (!req || NO_CANCEL.includes(req.status)) return;
    if (!window.confirm("Cancel this request? [क्या आप यह अनुरोध रद्द करना चाहते हैं?]")) return;
    setCancelling(true);
    setCancelNotice(null);
    try {
      await post(`/requests/${encodeURIComponent(req.id)}/transition`, {
        to: "cancelled",
        actor: `factory:${factoryId || "unknown"}`,
        note: "Cancelled from factory portal",
      });
      setCancelNotice({ tone: "info", text: "Request cancelled. [अनुरोध रद्द कर दिया गया]" });
      setReloadTick((t) => t + 1);
      onChanged?.();
    } catch (err) {
      setCancelNotice({ tone: "danger", text: err?.message || "Could not cancel. Try again. [रद्द नहीं हो पाया]" });
    } finally {
      setCancelling(false);
    }
  }

  const sideNote = req ? SIDE_NOTE[req.status] : null;
  const emptyText = loadState === "notfound"
    ? "No request with this ID. Check the number. [इस नंबर का अनुरोध नहीं मिला]"
    : "No request selected yet. Raise one or open one from History. [कोई अनुरोध नहीं चुना गया]";

  return (
    <section id="panel-tracker" className="card" aria-labelledby="tracker-title" hidden={hidden}>
      <h2 id="tracker-title">Live tracker <span lang="hi">[लाइव ट्रैकर]</span></h2>

      <form id="lookup-form" className="lookup-form" onSubmit={submitLookup} noValidate>
        <Field id="lookup-id" label={<>Request ID <span lang="hi">[अनुरोध नंबर]</span></>}>
          <input
            id="lookup-id"
            className="input"
            type="text"
            autoComplete="off"
            placeholder="R-000123"
            value={lookupText}
            onChange={(e) => setLookupText(e.target.value)}
          />
        </Field>
        <button type="submit" className="btn">Load [खोलें]</button>
      </form>
      <Alert tone="danger" role="alert">{lookupError}</Alert>

      {target?.notice ? <Alert tone="success" role="status">{target.notice}</Alert> : null}
      {loadState === "error" ? <Alert tone="danger" role="alert">{loadError}</Alert> : null}
      <Alert tone={cancelNotice?.tone} role="status">{cancelNotice?.text}</Alert>

      {loadState === "loading" && !req ? <div className="skeleton skeleton-card" aria-hidden="true" /> : null}

      {!req && loadState !== "loading" ? (
        <div className="empty-state">
          <p className="empty-state-text">{emptyText}</p>
        </div>
      ) : null}

      {req ? (
        <div className="tracker-body">
          <p id="tracker-meta">
            {`${req.id} · ${req.part_query || "—"} · Qty ${req.qty_needed ?? "—"} · ${URGENCY_LABEL[req.urgency] || req.urgency || "—"}`}
          </p>
          <p id="tracker-status" aria-live="polite">
            <Badge status={req.status} labels={STATUS_LABEL} />{" "}
            <span>{`Updated ${fmtTime(req.updated_at)}`}</span>
          </p>
          {sideNote ? <Alert tone={sideNote.tone} role="status">{sideNote.text}</Alert> : null}
          <HoldTimer req={req} />
          <Stepper req={req} />

          <h3>Ranked offers <span lang="hi">[रैंक वाले प्रस्ताव]</span></h3>
          <OffersTable req={req} supplierNames={supplierNames} />

          <button type="button" className="btn btn-danger" disabled={NO_CANCEL.includes(req.status) || cancelling} onClick={cancelRequest}>
            Cancel request [अनुरोध रद्द करें]
          </button>
        </div>
      ) : null}
    </section>
  );
}

function HoldTimer({ req }) {
  const now = useNow(1000);
  if (req.status !== "held" || !req.hold_expires_at) return null;
  const end = Date.parse(req.hold_expires_at);
  if (!Number.isFinite(end)) return null;
  const left = end - now;
  const text = left > 0
    ? `Supplier is holding the stock for you. Hold ends in ${fmtHms(left)}. [स्टॉक आपके लिए रोका गया है — समय: ${fmtHms(left)}]`
    : "Hold time ended. We are checking the next supplier. [रोक का समय खत्म — अगला आपूर्तिकर्ता देखा जा रहा है]";
  return <Alert tone="warning" role="status">{text}</Alert>;
}

function stepTime(step, req, history) {
  let latest = null;
  for (const h of history) {
    if (h && h.to === step && (!latest || timeOf(h.at) >= timeOf(latest.at))) latest = h;
  }
  if (latest) return fmtTime(latest.at);
  if (step === "open" && req.created_at) return fmtTime(req.created_at);
  return "—";
}

function Stepper({ req }) {
  const history = Array.isArray(req.history) ? req.history : [];
  const shown = Object.prototype.hasOwnProperty.call(SIDE_DISPLAY, req.status) ? SIDE_DISPLAY[req.status] : req.status;
  const curIdx = shown ? STEPS.indexOf(shown) : -1;
  const isAlert = req.status in SIDE_NOTE && req.status !== "cancelled";

  return (
    <ol className="stepper" aria-label="Request progress [अनुरोध की प्रगति]">
      {STEPS.map((step, idx) => {
        const classes = [];
        if (curIdx >= 0 && idx < curIdx) classes.push("is-done");
        if (idx === curIdx) classes.push(isAlert ? "is-alert" : "is-current");
        return (
          <li
            key={step}
            className={`step ${classes.join(" ")}`.trim()}
            data-step={step}
            aria-current={idx === curIdx ? "step" : undefined}
          >
            <span className="step-label">{STATUS_LABEL[step]}</span>
            <small className="muted-note">{stepTime(step, req, history)}</small>
          </li>
        );
      })}
    </ol>
  );
}

function OffersTable({ req, supplierNames }) {
  const offers = (Array.isArray(req.offers) ? req.offers : []).slice().sort(compareOffers);
  if (offers.length === 0) {
    return (
      <div className="empty-state">
        <p className="empty-state-text">
          {req.status === "no_match"
            ? "No supplier within radius yet. We will retry when new stock appears. [पास में कोई आपूर्तिकर्ता नहीं — नया स्टॉक आने पर फिर खोजेंगे]"
            : "No offers yet. We are checking nearby suppliers and dealers. [अभी कोई प्रस्ताव नहीं — पास के आपूर्तिकर्ता जांचे जा रहे हैं]"}
        </p>
      </div>
    );
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Rank [रैंक]</th>
            <th scope="col">Supplier [आपूर्तिकर्ता]</th>
            <th scope="col">Distance [दूरी]</th>
            <th scope="col">ETA [समय]</th>
            <th scope="col">Qty [मात्रा]</th>
            <th scope="col">Price [कीमत]</th>
            <th scope="col">Score [स्कोर]</th>
            <th scope="col">State [स्थिति]</th>
          </tr>
        </thead>
        <tbody>
          {offers.map((o, i) => (
            <tr key={o.id ?? `${o.supplier_id}-${i}`} data-best={i === 0 ? "true" : undefined}>
              <td>{i === 0 ? "1 · Best [सबसे अच्छा]" : String(i + 1)}</td>
              <td>{supplierNames?.get(o.supplier_id) || `Supplier ${o.supplier_id}`}</td>
              <td>{fmtNum(o.distance_km, 1, " km")}</td>
              <td>{fmtNum(o.eta_hours, 1, " h")}</td>
              <td>{o.qty ?? "—"}</td>
              <td>{Number.isFinite(o.price_inr) ? fmtRupees(o.price_inr) : "—"}</td>
              <td>{fmtNum(o.score, 2)}</td>
              <td><Badge status={o.state} labels={OFFER_LABEL} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
