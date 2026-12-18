/*
 * Voice and text order composer (Hindi, Marathi, English).
 *
 * mountVoiceOrder(root) renders a composer inside `root`. It uses the browser
 * SpeechRecognition API when present and always keeps a typing fallback. The
 * parsed result is a draft only: confirming dispatches a `sparesetu:voice-draft`
 * CustomEvent on `root` for the factory to act on. This module never creates a request.
 */

const MAX_CHARS = 500;
const LANGS = [
  { code: "en-IN", label: "English" },
  { code: "hi-IN", label: "हिन्दी" },
  { code: "mr-IN", label: "मराठी" },
];

function apiBase() {
  const base = (typeof window !== "undefined" && window.SPARESETU_API_BASE) || "/api/v1";
  return String(base).replace(/\/+$/, "");
}

function getRecognitionCtor() {
  if (typeof window === "undefined") return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2), value);
    } else if (value !== undefined && value !== null && value !== false) {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const URGENCY_LABEL = {
  critical: "Line down: critical",
  high: "Urgent",
  normal: "Normal",
};

const LANGUAGE_LABEL = { en: "English", hi: "Hindi", mr: "Marathi" };

const WARNING_TEXT = {
  quantity_defaulted_to_1: "No quantity heard, so it is set to 1. Check it.",
  quantity_out_of_range: "Quantity looks wrong. Enter it again.",
  part_not_found: "No part name found.",
  part_name_unrecognised: "Part name is not a known word. Check the spelling.",
};

/** Render a parse result into `container` using only textContent (no HTML injection). */
function renderResult(container, result, onConfirm, onEdit) {
  container.replaceChildren();
  if (!result) return;

  const urgency = result.urgency || "normal";
  const head = el("div", { class: "vo-result-head" }, [
    el("span", { class: `vo-badge vo-badge--${urgency}`, text: URGENCY_LABEL[urgency] || urgency }),
    el("span", { class: "vo-lang", text: LANGUAGE_LABEL[result.language] || result.language }),
  ]);

  const fields = el("dl", { class: "vo-fields" }, [
    el("dt", { text: "Part" }),
    el("dd", { text: result.part_text || "(not found)" }),
    el("dt", { text: "Quantity" }),
    el("dd", {
      text: `${result.quantity} ${result.unit || "nos"}${result.quantity_source === "default" ? " (default)" : ""}`,
    }),
    el("dt", { text: "Confidence" }),
    el("dd", {}, [
      el("span", { class: "vo-meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "1", "aria-valuenow": String(result.confidence) }, [
        el("span", { class: "vo-meter-fill", style: `width:${Math.round((result.confidence || 0) * 100)}%` }),
      ]),
      el("span", { class: "vo-meter-label", text: ` ${Math.round((result.confidence || 0) * 100)}%` }),
    ]),
  ]);

  const warnings = (result.warnings || []).map((w) =>
    el("li", { text: WARNING_TEXT[w] || w })
  );
  const notes = warnings.length
    ? el("ul", { class: "vo-warnings", role: "status" }, warnings)
    : el("p", { class: "vo-ok", text: "Draft looks complete. Confirm to send it to the factory queue." });

  const actions = el("div", { class: "vo-actions" }, [
    el("button", {
      type: "button",
      class: "vo-btn vo-btn--primary",
      disabled: result.part_text ? false : true,
      onclick: () => onConfirm(result),
      text: "Confirm draft",
    }),
    el("button", { type: "button", class: "vo-btn", onclick: onEdit, text: "Edit text" }),
  ]);

  const draftNote = el("p", { class: "vo-draft-note", text: "Draft only. Nothing is created until the factory confirms." });

  container.append(head, fields, notes, actions, draftNote);
}

/**
 * Mount the composer into `root`. Returns { parse, destroy, supportsVoice }.
 * `root` must be an element; if omitted, the element with id "voice-order-root" is used.
 */
export function mountVoiceOrder(root = document.getElementById("voice-order-root")) {
  if (!root) throw new Error("mountVoiceOrder: root element not found");
  root.classList.add("vo-root");

  const Recognition = getRecognitionCtor();
  const supportsVoice = Boolean(Recognition);
  let recognition = null;
  let listening = false;
  let controller = null;
  let destroyed = false;

  const status = el("p", { class: "vo-status", role: "status", "aria-live": "polite" });
  const textarea = el("textarea", {
    class: "vo-input",
    rows: "3",
    maxlength: String(MAX_CHARS),
    placeholder: "e.g. chhe nos six-o-five-two-RS bearing chahiye, line band hai",
    "aria-label": "Order text",
  });
  const counter = el("span", { class: "vo-counter", "aria-live": "off", text: `0 / ${MAX_CHARS}` });
  const langSelect = el("select", { class: "vo-lang-select", "aria-label": "Speech language" },
    LANGS.map((l) => el("option", { value: l.code, text: l.label })));
  const micBtn = el("button", {
    type: "button",
    class: "vo-btn vo-btn--mic",
    "aria-pressed": "false",
    text: supportsVoice ? "Speak" : "Voice not available",
    disabled: supportsVoice ? false : true,
  });
  const parseBtn = el("button", { type: "button", class: "vo-btn vo-btn--primary", text: "Read order" });
  const resultBox = el("div", { class: "vo-result", "aria-live": "polite" });

  const voiceRow = el("div", { class: "vo-row" }, [micBtn, langSelect]);
  const controls = el("div", { class: "vo-row vo-row--end" }, [counter, parseBtn]);
  const shell = el("section", { class: "vo-card" }, [
    el("h3", { class: "vo-title", text: "Tell us what you need" }),
    el("p", {
      class: "vo-hint",
      text: supportsVoice
        ? "Speak or type in English, Hindi or Marathi."
        : "Voice input is not supported in this browser. Type in English, Hindi or Marathi.",
    }),
    voiceRow,
    textarea,
    controls,
    status,
    resultBox,
  ]);
  root.replaceChildren(shell);

  function setStatus(msg, kind = "info") {
    status.textContent = msg;
    status.dataset.kind = kind;
  }

  function updateCounter() {
    counter.textContent = `${textarea.value.length} / ${MAX_CHARS}`;
  }

  async function parse(text = textarea.value) {
    if (destroyed) return null;
    const trimmed = String(text).trim();
    if (!trimmed) {
      setStatus("Type or speak an order first.", "error");
      return null;
    }
    if (trimmed.length > MAX_CHARS) {
      setStatus(`Keep the order under ${MAX_CHARS} characters.`, "error");
      return null;
    }
    if (controller) controller.abort();
    controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    parseBtn.disabled = true;
    setStatus("Reading your order...", "info");
    try {
      const res = await fetch(`${apiBase()}/features/voice/parse`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ text: trimmed }),
        signal: controller ? controller.signal : undefined,
      });
      if (res.status === 422) {
        setStatus(`Text must be 1 to ${MAX_CHARS} characters.`, "error");
        resultBox.replaceChildren();
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = await res.json();
      setStatus("Draft ready. Check it and confirm.", "ok");
      renderResult(resultBox, result, confirmDraft, () => textarea.focus());
      return result;
    } catch (err) {
      if (err && err.name === "AbortError") return null;
      setStatus("Could not read the order. Try again.", "error");
      return null;
    } finally {
      parseBtn.disabled = false;
    }
  }

  function confirmDraft(result) {
    root.dispatchEvent(new CustomEvent("sparesetu:voice-draft", {
      bubbles: true,
      detail: { draft: result.draft, parsed: result },
    }));
    setStatus("Draft sent to the factory for confirmation.", "ok");
  }

  function stopListening() {
    listening = false;
    micBtn.setAttribute("aria-pressed", "false");
    micBtn.textContent = "Speak";
    if (recognition) {
      try { recognition.stop(); } catch (_) { /* already stopped */ }
    }
  }

  function startListening() {
    if (!Recognition) return;
    recognition = new Recognition();
    recognition.lang = langSelect.value;
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;
    let finalText = textarea.value ? `${textarea.value} ` : "";

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += `${piece} `;
        else interim += piece;
      }
      textarea.value = (finalText + interim).slice(0, MAX_CHARS);
      updateCounter();
    };
    recognition.onerror = (event) => {
      const reason = event && event.error ? event.error : "unknown";
      setStatus(reason === "not-allowed"
        ? "Microphone permission denied. Type the order instead."
        : `Voice input stopped (${reason}). You can type instead.`, "error");
      stopListening();
    };
    recognition.onend = () => {
      if (listening) stopListening();
      setStatus("Voice captured. Read the order to check it.", "ok");
    };

    listening = true;
    micBtn.setAttribute("aria-pressed", "true");
    micBtn.textContent = "Listening...";
    setStatus("Listening. Speak your order.", "info");
    try {
      recognition.start();
    } catch (_) {
      stopListening();
      setStatus("Could not start the microphone. Type the order instead.", "error");
    }
  }

  const onMic = () => (listening ? stopListening() : startListening());
  const onInput = () => updateCounter();
  const onParse = () => parse();
  const onKey = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") parse();
  };

  micBtn.addEventListener("click", onMic);
  parseBtn.addEventListener("click", onParse);
  textarea.addEventListener("input", onInput);
  textarea.addEventListener("keydown", onKey);
  updateCounter();

  function destroy() {
    destroyed = true;
    if (controller) controller.abort();
    if (listening) stopListening();
    micBtn.removeEventListener("click", onMic);
    parseBtn.removeEventListener("click", onParse);
    textarea.removeEventListener("input", onInput);
    textarea.removeEventListener("keydown", onKey);
    root.replaceChildren();
  }

  return { parse, destroy, supportsVoice };
}

export default mountVoiceOrder;
