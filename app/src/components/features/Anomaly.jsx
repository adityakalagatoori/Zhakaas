// Counterfeit and anomaly check. POST /api/v1/features/anomaly/check
// The result is a review flag only. No supplier is named or accused.
// If the check cannot run, the listing is treated as hidden pending review.
import { useState } from "react";
import { featurePost, numberOrNull } from "./featureApi.js";
import { Alert, Field } from "./common.jsx";

const CATEGORIES = ["bearing", "belt", "sensor", "valve", "motor", "gearbox", "seal", "other"];

const ACTION_LABEL = {
  show: "Show listing",
  show_with_warning: "Show with warning",
  hide_pending_review: "Hide pending review",
};

const RULE_LABEL = {
  price_below_cluster_median: "Price vs cluster median",
  part_number_format: "Part number format",
  duplicate_listing: "Duplicate listing",
  quantity_jump: "Quantity jump",
  supplier_review_flag: "Supplier review flag",
};

const SAMPLES = {
  ordinary: { label: "Ordinary", supplier: "S-101", category: "bearing", partNumber: "6000", rawName: "Deep groove ball bearing 6000", qty: "10", price: "480" },
  price: { label: "Low price", supplier: "S-102", category: "bearing", partNumber: "6000", rawName: "Bearing 6000 bulk lot", qty: "12", price: "90" },
  partno: { label: "Bad part number", supplier: "S-103", category: "belt", partNumber: "A1016", rawName: "V belt A 1016", qty: "4", price: "310" },
};

function localMinuteValue() {
  const d = new Date();
  d.setSeconds(0, 0);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toPayload(v) {
  const parsed = v.observed ? new Date(v.observed) : new Date();
  const observed = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return {
    listing: {
      supplier_id: v.supplier.trim(),
      category: v.category,
      part_number: v.partNumber.trim() || null,
      raw_name: v.rawName.trim(),
      qty: numberOrNull(v.qty),
      price_inr: numberOrNull(v.price),
      observed_at: observed.toISOString().replace(".000Z", "Z"),
    },
    peers: [],
  };
}

export default function Anomaly() {
  const [values, setValues] = useState(() => ({
    supplier: "",
    category: "bearing",
    partNumber: "",
    rawName: "",
    qty: "",
    price: "",
    observed: localMinuteValue(),
  }));
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState("");

  async function runCheck(v) {
    if (!v.supplier.trim()) {
      setNotice("Enter a supplier ID to run the check.");
      setResult(null);
      setFailed(false);
      return;
    }
    setNotice("");
    setChecking(true);
    setResult(null);
    setFailed(false);
    try {
      const body = await featurePost("anomaly", "/check", toPayload(v));
      setResult(body);
    } catch (_) {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    runCheck(values);
  }

  function onSample(key) {
    const s = SAMPLES[key];
    const next = {
      ...values,
      supplier: s.supplier,
      category: s.category,
      partNumber: s.partNumber,
      rawName: s.rawName,
      qty: s.qty,
      price: s.price,
    };
    setValues(next);
    runCheck(next);
  }

  const set = (field) => (e) => setValues({ ...values, [field]: e.target.value });
  const score = result ? Math.max(0, Math.min(100, Number(result.risk_score) || 0)) : 0;
  const action = result ? result.recommended_action : null;

  return (
    <section className="anomaly" aria-labelledby="anomaly-title">
      <h2 id="anomaly-title" className="anomaly-title">Counterfeit and Anomaly Check</h2>
      <p className="anomaly-lede">Flags listings for human review before they are shown as available.</p>

      <div className="anomaly-samples" role="group" aria-label="Sample listings">
        {Object.entries(SAMPLES).map(([key, s]) => (
          <button key={key} type="button" className="btn btn-sm" onClick={() => onSample(key)}>
            {s.label}
          </button>
        ))}
      </div>

      <form className="anomaly-form feat-form" onSubmit={onSubmit} noValidate>
        <Field label="Supplier ID" htmlFor="anomaly-supplier">
          <input id="anomaly-supplier" className="input" type="text" maxLength={64} autoComplete="off"
            value={values.supplier} onChange={set("supplier")} />
        </Field>
        <Field label="Category" htmlFor="anomaly-category">
          <select id="anomaly-category" className="select" value={values.category} onChange={set("category")}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label="Part number" htmlFor="anomaly-part">
          <input id="anomaly-part" className="input" type="text" maxLength={64} autoComplete="off"
            value={values.partNumber} onChange={set("partNumber")} />
        </Field>
        <Field label="Listing text" htmlFor="anomaly-name">
          <input id="anomaly-name" className="input" type="text" maxLength={300} autoComplete="off"
            value={values.rawName} onChange={set("rawName")} />
        </Field>
        <Field label="Quantity" htmlFor="anomaly-qty">
          <input id="anomaly-qty" className="input" type="number" min="0" step="1" value={values.qty} onChange={set("qty")} />
        </Field>
        <Field label="Price (INR)" htmlFor="anomaly-price">
          <input id="anomaly-price" className="input" type="number" min="0" step="1" value={values.price} onChange={set("price")} />
        </Field>
        <Field label="Observed at" htmlFor="anomaly-time">
          <input id="anomaly-time" className="input" type="datetime-local" value={values.observed} onChange={set("observed")} />
        </Field>
        <div className="anomaly-actions">
          <button className="btn btn-primary" type="submit" disabled={checking}>
            {checking ? "Checking…" : "Run check"}
          </button>
        </div>
      </form>

      <div className="anomaly-result" aria-live="polite">
        {notice ? <Alert kind="danger" role="alert">{notice}</Alert> : null}
        {checking ? <p className="anomaly-note">Checking listing...</p> : null}

        {failed ? (
          <>
            <div className="anomaly-head">
              <span className="anomaly-badge anomaly-hide_pending_review">{ACTION_LABEL.hide_pending_review}</span>
            </div>
            <Alert kind="danger" role="alert">
              The check could not run. Keep this listing hidden until it is checked.
            </Alert>
          </>
        ) : null}

        {result && !checking ? (
          <>
            <div className="anomaly-head">
              <span className={`anomaly-badge anomaly-${action}`}>{ACTION_LABEL[action] || action}</span>
              <span className="anomaly-score">{`Risk ${score}/100 (${result.risk_level})`}</span>
            </div>
            <div className="anomaly-meter" role="meter" aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={score} aria-label="Risk score">
              <span className="anomaly-meter-fill" style={{ width: `${score}%` }} />
            </div>
            {!result.reasons || result.reasons.length === 0 ? (
              <p className="anomaly-clear">No anomaly patterns found. Listing can be shown.</p>
            ) : (
              <ul className="anomaly-reasons">
                {result.reasons.map((r, i) => (
                  <li key={`${r.rule}-${i}`}>
                    <strong>{RULE_LABEL[r.rule] || r.rule}</strong>
                    {` (+${r.weight}): ${r.message}`}
                  </li>
                ))}
              </ul>
            )}
            <p className="anomaly-note">{result.note || ""}</p>
          </>
        ) : null}
      </div>
    </section>
  );
}
