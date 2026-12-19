// Voice and text order composer (Hindi, Marathi, English). POST /api/v1/features/voice/parse
// Uses the browser SpeechRecognition API when present and always keeps a typing fallback.
// The parsed result is a draft only. This screen never creates a request.
import { useEffect, useRef, useState } from "react";
import { describeError, featurePost } from "./featureApi.js";
import { Alert } from "./common.jsx";

const MAX_CHARS = 500;
const LANGS = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी" },
  { code: "mr-IN", label: "मराठी" },
];
const URGENCY_LABEL = { critical: "Line down: critical", high: "Urgent", normal: "Normal" };
const LANGUAGE_LABEL = { en: "English", hi: "Hindi", mr: "Marathi" };
const WARNING_TEXT = {
  quantity_defaulted_to_1: "No quantity heard, so it is set to 1. Check it.",
  quantity_out_of_range: "Quantity looks wrong. Enter it again.",
  part_not_found: "No part name found.",
  part_name_unrecognised: "Part name is not a known word. Check the spelling.",
};

function getRecognitionCtor() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function Result({ result, onConfirm, onEdit, confirmed }) {
  const urgency = result.urgency || "normal";
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const pct = Math.round((Number(result.confidence) || 0) * 100);
  return (
    <div className="vo-result-box">
      <div className="vo-result-head">
        <span className={`vo-badge vo-badge--${urgency}`}>{URGENCY_LABEL[urgency] || urgency}</span>
        <span className="vo-lang">{LANGUAGE_LABEL[result.language] || result.language}</span>
      </div>
      <dl className="vo-fields">
        <dt>Part</dt>
        <dd>{result.part_text || "(not found)"}</dd>
        <dt>Quantity</dt>
        <dd>{`${result.quantity} ${result.unit || "nos"}${result.quantity_source === "default" ? " (default)" : ""}`}</dd>
        <dt>Confidence</dt>
        <dd>
          <span className="vo-meter" role="meter" aria-valuemin={0} aria-valuemax={1} aria-valuenow={Number(result.confidence) || 0}>
            <span className="vo-meter-fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="vo-meter-label">{` ${pct}%`}</span>
        </dd>
      </dl>
      {warnings.length ? (
        <ul className="vo-warnings" role="status">
          {warnings.map((w) => <li key={w}>{WARNING_TEXT[w] || w}</li>)}
        </ul>
      ) : (
        <p className="vo-ok">Draft looks complete. Confirm to hold it for factory confirmation.</p>
      )}
      <div className="vo-actions">
        <button type="button" className="btn btn-primary" disabled={!result.part_text || confirmed} onClick={onConfirm}>
          {confirmed ? "Draft confirmed" : "Confirm draft"}
        </button>
        <button type="button" className="btn" onClick={onEdit}>Edit text</button>
      </div>
      <p className="vo-draft-note">Draft only. Nothing is created until the factory confirms.</p>
    </div>
  );
}

export default function VoiceOrder() {
  const [text, setText] = useState("");
  const [lang, setLang] = useState("en-IN");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ text: "", kind: "info" });
  const [result, setResult] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const recognitionRef = useRef(null);
  const textareaRef = useRef(null);
  const Recognition = getRecognitionCtor();
  const supportsVoice = Boolean(Recognition);

  useEffect(() => () => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try { rec.stop(); } catch (_) { /* already stopped */ }
    }
  }, []);

  function stopListening() {
    setListening(false);
    const rec = recognitionRef.current;
    if (rec) {
      try { rec.stop(); } catch (_) { /* already stopped */ }
    }
  }

  function startListening() {
    if (!Recognition) return;
    const rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    recognitionRef.current = rec;
    let finalText = text ? `${text} ` : "";
    let errored = false;

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += `${piece} `;
        else interim += piece;
      }
      setText((finalText + interim).slice(0, MAX_CHARS));
    };
    rec.onerror = (event) => {
      errored = true;
      const reason = event && event.error ? event.error : "unknown";
      setStatus({
        text: reason === "not-allowed"
          ? "Microphone permission denied. Type the order instead."
          : `Voice input stopped (${reason}). You can type instead.`,
        kind: "danger",
      });
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
      if (!errored) setStatus({ text: "Voice captured. Read the order to check it.", kind: "ok" });
    };

    setListening(true);
    setStatus({ text: "Listening. Speak your order.", kind: "info" });
    try {
      rec.start();
    } catch (_) {
      setListening(false);
      setStatus({ text: "Could not start the microphone. Type the order instead.", kind: "danger" });
    }
  }

  async function onParse(e) {
    if (e) e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      setStatus({ text: "Type or speak an order first.", kind: "danger" });
      return;
    }
    if (trimmed.length > MAX_CHARS) {
      setStatus({ text: `Keep the order under ${MAX_CHARS} characters.`, kind: "danger" });
      return;
    }
    setBusy(true);
    setConfirmed(false);
    setStatus({ text: "Reading your order...", kind: "info" });
    try {
      const body = await featurePost("voice", "/parse", { text: trimmed });
      setResult(body);
      setStatus({ text: "Draft ready. Check it and confirm.", kind: "ok" });
    } catch (err) {
      setResult(null);
      const invalid = err && err.status === 422;
      setStatus({
        text: invalid
          ? `Text must be 1 to ${MAX_CHARS} characters.`
          : describeError(err, "Could not read the order. Try again."),
        kind: "danger",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="vo-root vo-card" aria-labelledby="vo-title">
      <h2 id="vo-title" className="vo-title">Tell us what you need</h2>
      <p className="vo-hint">
        {supportsVoice
          ? "Speak or type in English, Hindi or Marathi."
          : "Voice input is not supported in this browser. Type in English, Hindi or Marathi."}
      </p>

      <div className="vo-row">
        <button
          type="button"
          className="vo-btn vo-btn--mic"
          aria-pressed={listening ? "true" : "false"}
          disabled={!supportsVoice}
          onClick={() => (listening ? stopListening() : startListening())}
        >
          {!supportsVoice ? "Voice not available" : listening ? "Listening..." : "Speak"}
        </button>
        <select className="vo-lang-select" aria-label="Speech language" value={lang} onChange={(e) => setLang(e.target.value)}>
          {LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
        </select>
      </div>

      <form onSubmit={onParse}>
        <textarea
          ref={textareaRef}
          className="vo-input textarea"
          rows={3}
          maxLength={MAX_CHARS}
          placeholder="e.g. chhe nos six-o-five-two-RS bearing chahiye, line band hai"
          aria-label="Order text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") onParse();
          }}
        />
        <div className="vo-row vo-row--end">
          <span className="vo-counter">{`${text.length} / ${MAX_CHARS}`}</span>
          <button type="submit" className="btn btn-primary" disabled={busy}>Read order</button>
        </div>
      </form>

      {status.text ? (
        status.kind === "danger" ? (
          <Alert kind="danger" role="alert">{status.text}</Alert>
        ) : (
          <p className={`vo-status is-${status.kind}`} role="status" aria-live="polite">{status.text}</p>
        )
      ) : null}

      {result ? (
        <Result
          result={result}
          confirmed={confirmed}
          onConfirm={() => setConfirmed(true)}
          onEdit={() => textareaRef.current && textareaRef.current.focus()}
        />
      ) : null}
    </section>
  );
}
