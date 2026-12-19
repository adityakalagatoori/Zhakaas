import { useRef, useState } from "react";
import { ApiError, isNetworkError, post } from "../../lib/api.js";
import { MAX_PART_CHARS, MAX_QTY, URGENCY_LABEL } from "../../lib/labels.js";
import { newKey, parseLocalInput, toLocalInput } from "../../lib/portalFormat.js";
import { useNow } from "../../lib/hooks.js";
import { Alert, ConsentBox, Field } from "../Form.jsx";
import PartSearch from "./PartSearch.jsx";
import UrgencyPicker from "./UrgencyPicker.jsx";
import DowntimeKpis from "./DowntimeKpis.jsx";

const FUTURE_SKEW_MS = 60 * 1000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const QTY_RE = /^\d+$/;
const CONSENT_TEXT = "I agree SpareSetu may share this request and my factory name with suppliers that match the part. [मैं सहमत हूँ]";

// Field errors the API can return for POST /requests. Anything else is shown as a form-level message.
const API_FIELD_KEYS = ["part_query", "qty_needed", "urgency", "line_stopped_at"];

function defaultStoppedAt() {
  const d = new Date();
  d.setSeconds(0, 0);
  return toLocalInput(d);
}

function focusField(key) {
  const target = {
    factory_id: () => document.getElementById("factory-select"),
    part_query: () => document.getElementById("part-search"),
    qty_needed: () => document.getElementById("qty"),
    urgency: () => document.querySelector(".urgency-group button"),
    line_stopped_at: () => document.getElementById("stopped-at"),
    consent: () => document.getElementById("consent-box"),
  }[key];
  target?.()?.focus();
}

/** Line-down request form. POSTs to /requests with X-Consent and an Idempotency-Key. */
export default function RequestForm({ hidden, factoryId, rate, onCreated }) {
  const now = useNow(1000);
  const [partText, setPartText] = useState("");
  const [part, setPart] = useState(null);
  const [qty, setQty] = useState("");
  const [urgency, setUrgency] = useState("line_down");
  const [stoppedAt, setStoppedAt] = useState(defaultStoppedAt);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState(null); // { tone, text }
  const [submitting, setSubmitting] = useState(false);
  // Idempotency-Key for the current submit. Kept only while a retry is safe; any edit drops it.
  const keyRef = useRef(null);

  const clearError = (key) =>
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  const edited = () => { keyRef.current = null; };

  function resetForm() {
    setPartText("");
    setPart(null);
    setQty("");
    setUrgency("line_down");
    setStoppedAt(defaultStoppedAt());
    setErrors({});
    keyRef.current = null;
  }

  function validate() {
    const errs = {};
    const text = partText.trim();
    if (!factoryId) errs.factory_id = "Choose your factory first. [पहले अपनी फैक्ट्री चुनें]";
    if (text.length < 2) errs.part_query = "Enter at least 2 letters of the part name. [पार्ट का नाम कम से कम 2 अक्षर में लिखें]";
    else if (text.length > MAX_PART_CHARS) errs.part_query = `Keep the part name under ${MAX_PART_CHARS} characters. [पार्ट का नाम ${MAX_PART_CHARS} अक्षरों से छोटा रखें]`;

    const raw = qty.trim();
    const q = QTY_RE.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) {
      errs.qty_needed = `Enter a whole number from 1 to ${MAX_QTY.toLocaleString("en-IN")}. [1 से ${MAX_QTY.toLocaleString("en-IN")} के बीच पूरी संख्या लिखें]`;
    }

    if (!URGENCY_LABEL[urgency]) errs.urgency = "Choose an urgency. [तात्कालिकता चुनें]";

    const at = parseLocalInput(stoppedAt);
    const t = Date.now();
    if (at === null) errs.line_stopped_at = "Enter when the line stopped. [बताएं लाइन कब बंद हुई]";
    else if (at - t > FUTURE_SKEW_MS) errs.line_stopped_at = "The stop time cannot be in the future. [बंद होने का समय भविष्य का नहीं हो सकता]";
    else if (t - at > MAX_AGE_MS) errs.line_stopped_at = "That is more than 30 days ago. Check the date. [यह 30 दिन से पुराना है, तारीख जांचें]";

    if (!consent) errs.consent = "Tick the consent box before sending. [भेजने से पहले सहमति बॉक्स चुनें]";

    return {
      errs,
      payload: { factory_id: factoryId, part_query: text, qty_needed: q, urgency },
    };
  }

  // Turns a failed POST into an alert, and maps API field errors back onto the fields.
  function describeFailure(err) {
    if (isNetworkError(err)) {
      return {
        tone: "warning",
        text: "Connection lost. Your entries are kept. Press Raise again; the retry is safe. [कनेक्शन टूटा — फिर से दबाएं, दोबारा भेजना सुरक्षित है]",
      };
    }
    keyRef.current = null;

    if (err instanceof ApiError && err.status === 400) {
      const fields = err.fields || {};
      const mapped = {};
      const leftovers = [];
      for (const [key, raw] of Object.entries(fields)) {
        const msg = Array.isArray(raw) ? raw.join(" ") : String(raw);
        if (API_FIELD_KEYS.includes(key)) mapped[key] = msg;
        else leftovers.push(`${key}: ${msg}`);
      }
      if (Object.keys(mapped).length) setErrors((prev) => ({ ...prev, ...mapped }));
      const text = Object.keys(mapped).length === 0
        ? [err.message, ...leftovers].join(" ")
        : leftovers.join(" ");
      return { tone: "danger", text: text || "Please check the highlighted fields. [कृपया चिह्नित जानकारी जांचें]" };
    }
    if (err instanceof ApiError && err.status === 409) {
      return {
        tone: "danger",
        text: `${err.message} Press Raise again to send it as a new request. [दोबारा दबाएं — नया अनुरोध भेजा जाएगा]`,
      };
    }
    if (err instanceof ApiError && err.status === 404) {
      return { tone: "danger", text: `${err.message} Check the factory in the picker above. [ऊपर फैक्ट्री जांचें]` };
    }
    if (err instanceof ApiError && err.status === 429) {
      return { tone: "warning", text: "Too many requests. Wait a minute and try again. [बहुत अधिक अनुरोध — एक मिनट बाद कोशिश करें]" };
    }
    if (err instanceof ApiError && err.status >= 500) {
      return { tone: "danger", text: "SpareSetu has a problem right now. Try again shortly. [सिस्टम में समस्या — थोड़ी देर बाद कोशिश करें]" };
    }
    return { tone: "danger", text: err?.message || "Something went wrong. [कुछ गड़बड़ हुई]" };
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    const { errs, payload } = validate();
    setErrors(errs);
    setAlert(errs.factory_id ? { tone: "danger", text: errs.factory_id } : null);
    if (Object.keys(errs).length) {
      const first = ["factory_id", "part_query", "qty_needed", "urgency", "line_stopped_at", "consent"].find((k) => errs[k]);
      focusField(first);
      return;
    }

    keyRef.current = keyRef.current || newKey();
    setSubmitting(true);
    try {
      const req = await post("/requests", payload, {
        consent: true,
        headers: { "Idempotency-Key": keyRef.current },
      });
      keyRef.current = null;
      if (!req || !req.id) {
        setAlert({ tone: "danger", text: "The server did not return a request ID. Check History before trying again. [अनुरोध नंबर नहीं मिला — इतिहास देखें]" });
        return;
      }
      resetForm();
      setAlert(null);
      onCreated(req);
    } catch (err) {
      setAlert(describeFailure(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section id="panel-request" className="card" aria-labelledby="request-title" hidden={hidden}>
      <h2 id="request-title">Line-down request <span lang="hi">[लाइन बंद होने का अनुरोध]</span></h2>
      <p>
        Tell us the part and how many you need. Nearby stock is ranked by distance, time and score.{" "}
        <span lang="hi">[पास का स्टॉक दूरी, समय और स्कोर से क्रम में दिखेगा]</span>
      </p>

      <form id="request-form" className="form-stack" onSubmit={onSubmit} noValidate>
        <PartSearch
          text={partText}
          selected={part}
          error={errors.part_query}
          onTextChange={(text) => {
            edited();
            setPartText(text);
            if (part && text.trim() !== (part.canonical_name || part.id)) setPart(null);
            clearError("part_query");
          }}
          onPick={(picked) => {
            edited();
            setPart(picked);
            setPartText(picked.canonical_name || picked.id);
            clearError("part_query");
          }}
        />

        <Field id="qty" label={<>Quantity needed <span lang="hi">[कितने चाहिए]</span></>} error={errors.qty_needed}>
          <input
            id="qty"
            className="input"
            type="number"
            inputMode="numeric"
            min="1"
            max={MAX_QTY}
            step="1"
            value={qty}
            aria-invalid={errors.qty_needed ? "true" : undefined}
            aria-describedby={errors.qty_needed ? "qty-error" : undefined}
            onChange={(e) => { edited(); setQty(e.target.value); clearError("qty_needed"); }}
          />
        </Field>

        <UrgencyPicker
          value={urgency}
          error={errors.urgency}
          onChange={(u) => { edited(); setUrgency(u); clearError("urgency"); }}
        />

        <Field id="stopped-at" label={<>Line stopped at <span lang="hi">[लाइन कब बंद हुई]</span></>} error={errors.line_stopped_at}>
          <input
            id="stopped-at"
            className="input"
            type="datetime-local"
            value={stoppedAt}
            aria-invalid={errors.line_stopped_at ? "true" : undefined}
            aria-describedby={errors.line_stopped_at ? "stopped-at-error" : undefined}
            onChange={(e) => { setStoppedAt(e.target.value); clearError("line_stopped_at"); }}
          />
        </Field>

        <DowntimeKpis stoppedAt={stoppedAt} rate={rate} now={now} />

        <ConsentBox
          id="consent-box"
          checked={consent}
          text={CONSENT_TEXT}
          error={errors.consent}
          onChange={(v) => { setConsent(v); clearError("consent"); }}
        />

        <Alert id="submit-alert" tone={alert?.tone} role="status">{alert?.text}</Alert>

        <div>
          <button id="submit-btn" type="submit" className="btn btn-primary" disabled={submitting} aria-busy={submitting}>
            {submitting ? "Sending… [भेजा जा रहा है]" : "Raise request [अनुरोध भेजें]"}
          </button>
        </div>
      </form>
    </section>
  );
}
