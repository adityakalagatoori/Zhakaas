import { useState } from "react";
import { ApiError, isNetworkError, post } from "../../lib/api.js";
import { Alert, ConsentBox, Field } from "../Form.jsx";

export const STOCK_CONSENT_TEXT = "I confirm this stock is mine to offer and may be shown to matching factories. [मैं पुष्टि करता हूँ]";
const UNITS = ["nos", "pcs", "pair", "set", "m", "kg"];

const todayIso = () => new Date().toISOString().slice(0, 10);

/** Quick add: one listing at a time, POST /stock. */
export default function StockAddForm({ supplierId, onSaved }) {
  const [name, setName] = useState("");
  const [partNumber, setPartNumber] = useState("");
  const [qty, setQty] = useState("");
  const [unit, setUnit] = useState("nos");
  const [expires, setExpires] = useState("");
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState(null); // { tone, text }
  const [busy, setBusy] = useState(false);

  const clearError = (key) => setErrors((prev) => {
    if (!(key in prev)) return prev;
    const next = { ...prev };
    delete next[key];
    return next;
  });

  function validate() {
    const errs = {};
    const trimmed = name.trim();
    if (!trimmed) errs.raw_name = "Enter the part name. [पार्ट का नाम लिखें]";
    else if (trimmed.length > 120) errs.raw_name = "Keep it under 120 characters. [120 अक्षरों से कम रखें]";
    const q = qty.trim();
    if (q !== "") {
      const n = Number(q);
      if (!Number.isInteger(n) || n < 0 || n > 100000) errs.qty = "Whole number from 0 to 100000, or leave blank if unknown. [0 से 100000, या खाली छोड़ें]";
    }
    if (!expires) errs.expires_at = "Pick an expiry date. [समाप्ति तिथि चुनें]";
    else if (Date.parse(expires) < Date.parse(todayIso())) errs.expires_at = "Expiry date is in the past. [समाप्ति तिथि बीत चुकी है]";
    if (!consent) errs.consent = "Tick the consent box before saving. [सहमति बॉक्स चुनें]";
    return errs;
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const errs = validate();
    setErrors(errs);
    setAlert(null);
    if (Object.keys(errs).length) return;

    const payload = {
      supplier_id: supplierId,
      raw_name: name.trim(),
      unit_raw: unit,
      expires_at: `${expires}T23:59:59Z`,
      source: "app",
    };
    if (partNumber.trim()) payload.part_number_raw = partNumber.trim();
    if (qty.trim() !== "") payload.qty_raw = qty.trim();

    setBusy(true);
    try {
      await post("/stock", payload, { consent: true });
      setName("");
      setPartNumber("");
      setQty("");
      setUnit("nos");
      setExpires("");
      setConsent(false);
      setErrors({});
      setAlert({ tone: "success", text: "Stock added. It is now visible to nearby factories after matching. [स्टॉक जुड़ गया]" });
      onSaved();
    } catch (err) {
      if (isNetworkError(err)) {
        setAlert({ tone: "danger", text: "Cannot reach SpareSetu right now. Your entry was not saved. [कनेक्शन नहीं — जानकारी सहेजी नहीं गई]" });
      } else if (err instanceof ApiError && err.status === 400) {
        const mapKey = { raw_name: "raw_name", qty_raw: "qty", expires_at: "expires_at" };
        const mapped = {};
        const leftovers = [];
        for (const [key, raw] of Object.entries(err.fields || {})) {
          const msg = Array.isArray(raw) ? raw.join(" ") : String(raw);
          if (mapKey[key]) mapped[mapKey[key]] = msg;
          else leftovers.push(`${key}: ${msg}`);
        }
        setErrors((prev) => ({ ...prev, ...mapped }));
        setAlert({ tone: "danger", text: [leftovers.length ? err.message : null, ...leftovers].filter(Boolean).join(" ") || err.message });
      } else {
        setAlert({ tone: "danger", text: err?.message || "Something went wrong. Try again. [कुछ गड़बड़ हुई]" });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="card">
      <h2>Quick add</h2>
      <form className="form-stack" onSubmit={submit} noValidate>
        <Field id="raw_name" label="Part name" error={errors.raw_name}>
          <input
            id="raw_name"
            className="input"
            name="raw_name"
            required
            maxLength={120}
            placeholder="e.g. Bearing 6205 2RS, belt B-52"
            value={name}
            aria-invalid={errors.raw_name ? "true" : undefined}
            onChange={(e) => { setName(e.target.value); clearError("raw_name"); }}
          />
        </Field>
        <Field id="part_number" label="Part number (optional)">
          <input
            id="part_number"
            className="input"
            name="part_number_raw"
            maxLength={60}
            autoComplete="off"
            value={partNumber}
            onChange={(e) => setPartNumber(e.target.value)}
          />
        </Field>
        <div className="row">
          <Field id="qty" label="Quantity" error={errors.qty}>
            <input
              id="qty"
              className="input"
              name="qty"
              type="number"
              min="0"
              max="100000"
              step="1"
              inputMode="numeric"
              placeholder="Blank if unknown"
              value={qty}
              aria-invalid={errors.qty ? "true" : undefined}
              onChange={(e) => { setQty(e.target.value); clearError("qty"); }}
            />
          </Field>
          <Field id="unit" label="Unit">
            <select id="unit" className="select" name="unit_raw" value={unit} onChange={(e) => setUnit(e.target.value)}>
              {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </Field>
        </div>
        <Field id="expires_at" label="Expiry date" error={errors.expires_at}>
          <input
            id="expires_at"
            className="input"
            name="expires_at"
            type="date"
            required
            value={expires}
            aria-invalid={errors.expires_at ? "true" : undefined}
            onChange={(e) => { setExpires(e.target.value); clearError("expires_at"); }}
          />
        </Field>
        <ConsentBox
          id="stock-consent"
          checked={consent}
          text={STOCK_CONSENT_TEXT}
          error={errors.consent}
          onChange={(v) => { setConsent(v); clearError("consent"); }}
        />
        <Alert tone={alert?.tone} role="status">{alert?.text}</Alert>
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving… [सहेजा जा रहा है]" : "Add stock"}</button>
        </div>
      </form>
    </article>
  );
}
