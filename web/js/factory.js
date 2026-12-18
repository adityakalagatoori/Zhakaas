/*
 * SpareSetu factory portal (D3).
 *
 * Vanilla ES module, no framework, no CDN. Works two ways:
 *   1. standalone: web/factory.html loads this file and mounts #factory-root automatically;
 *   2. route fragment: the shell router calls  mountFactory(rootElement)  and gets back an unmount function.
 *
 * Talks to the API through web/js/api.js (SpareSetuAPI). It falls back to web/data/*.json
 * when the API is unreachable. Every dynamic value is set with textContent, never innerHTML.
 */

import { SpareSetuAPI as API, CONSENT_HEADERS, ensureConsent, requireConsent } from "./api.js";

const POLL_MS = 5000;            // tracker refresh while a request is open
const SUGGEST_MS = 250;          // debounce for part suggestions
const MAX_QTY = 10000;
const MAX_PART_CHARS = 200;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 60 * 1000;
const FACTORY_KEY = "sparesetu.factoryId";
const REQUEST_ID_RE = /^R-[A-Za-z0-9-]{1,40}$/i;
const QTY_RE = /^\d+$/;

const STATUS_LABEL = {
  open: "Open [खुला]",
  matched: "Matched [मिलान हुआ]",
  held: "Held [रोका गया]",
  accepted: "Accepted [स्वीकार]",
  dispatched: "Dispatched [रवाना]",
  delivered: "Delivered [पहुँचा]",
  closed: "Closed [बंद]",
  no_match: "No match [कोई मिलान नहीं]",
  dispatch_failed: "Dispatch failed [भेजने में विफल]",
  cancelled: "Cancelled [रद्द]",
};
const OFFER_LABEL = {
  offered: "Offered [प्रस्ताव]",
  held: "Held [रोका गया]",
  accepted: "Accepted [स्वीकार]",
  rejected: "Rejected [अस्वीकार]",
  expired: "Expired [समय समाप्त]",
  delivered: "Delivered [पहुँचा]",
};
const URGENCY_LABEL = {
  line_down: "Line down [लाइन बंद]",
  critical: "Critical [गंभीर]",
  planned: "Planned [योजनाबद्ध]",
};
const STEPS = ["open", "matched", "held", "accepted", "dispatched", "delivered", "closed"];
// Side states are drawn on the nearest main step.
const SIDE_DISPLAY = { no_match: "open", dispatch_failed: "matched", cancelled: null };
const SIDE_NOTE = {
  no_match: { tone: "warning", text: "No supplier within radius yet. We will match again when new stock appears. [पास में कोई स्टॉक नहीं — नया स्टॉक आने पर फिर खोजेंगे]" },
  dispatch_failed: { tone: "warning", text: "The supplier could not dispatch. We are offering the next supplier. [आपूर्तिकर्ता भेज नहीं पाया — अगला विकल्प दिया जा रहा है]" },
  cancelled: { tone: "info", text: "This request was cancelled. [यह अनुरोध रद्द हो चुका है]" },
};
const TERMINAL = ["closed", "cancelled"];
const NO_CANCEL = ["delivered", "closed", "cancelled"];
const FIELD_TARGET = {
  factory_id: "factory-error",
  part_query: "part-error",
  part_id: "part-error",
  qty_needed: "qty-error",
  urgency: "urgency-error",
  line_stopped_at: "stopped-error",
};
const FIELD_ORDER = ["factory_id", "part_query", "qty_needed", "urgency", "line_stopped_at"];

/* ---------- small helpers ---------- */

function newKey() {
  if (globalThis.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function fmtTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  return new Date(t).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function fmtRupees(n) {
  return Number.isFinite(n) ? `₹${Math.round(n).toLocaleString("en-IN")}` : "—";
}

function fmtHms(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((x) => String(x).padStart(2, "0")).join(":");
}

function fmtNum(x, digits, unit = "") {
  return Number.isFinite(x) ? `${x.toFixed(digits)}${unit}` : "—";
}

function toLocalInput(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

function parseLocalInput(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

function timeOf(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function asArray(body, keys) {
  if (Array.isArray(body)) return body;
  for (const k of keys) if (body && Array.isArray(body[k])) return body[k];
  return [];
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

function cell(text) {
  return el("td", text);
}

function badge(status, labels) {
  const span = el("span", labels[status] || status, `badge badge-${status}`);
  span.dataset.status = status;
  return span;
}

const TONE_CLASS = { danger: "alert-danger", warn: "alert-warning", warning: "alert-warning", info: "alert-info", success: "alert-success" };

function showAlert(node, text, tone = "danger") {
  if (!node) return;
  node.textContent = text || "";
  node.hidden = !text;
  node.classList.remove(...Object.values(TONE_CLASS));
  node.classList.add(TONE_CLASS[tone] || TONE_CLASS.danger);
}

function readSaved() {
  try { return localStorage.getItem(FACTORY_KEY); } catch { return null; }
}

function writeSaved(id) {
  try { localStorage.setItem(FACTORY_KEY, id); } catch { /* private mode: ignore */ }
}

function compareOffers(a, b) {
  const sa = Number.isFinite(a.score) ? a.score : -1;
  const sb = Number.isFinite(b.score) ? b.score : -1;
  if (sa !== sb) return sb - sa;
  const ea = Number.isFinite(a.eta_hours) ? a.eta_hours : Infinity;
  const eb = Number.isFinite(b.eta_hours) ? b.eta_hours : Infinity;
  return ea < eb ? -1 : ea > eb ? 1 : 0;
}

function normalizeCandidates(body) {
  return asArray(body, ["candidates", "matches", "results", "items"])
    .map((item) => {
      const part = item && item.part && typeof item.part === "object" ? item.part : item;
      const score = Number.isFinite(item && item.score) ? item.score : Number.isFinite(part && part.score) ? part.score : null;
      return part && part.id ? { part, score } : null;
    })
    .filter(Boolean)
    .slice(0, 8);
}

// Offline fallback: plain token matching over web/data/parts.json.
function localPartMatch(text, parts) {
  const tokens = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const scored = [];
  for (const p of parts) {
    const hay = [p.canonical_name, p.part_number, ...(p.aliases || [])].filter(Boolean).join(" ").toLowerCase();
    const hits = tokens.filter((t) => hay.includes(t)).length;
    if (hits) scored.push({ part: p, score: hits / tokens.length });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 8);
}

function specSummary(spec) {
  if (!spec || typeof spec !== "object") return "";
  return Object.entries(spec).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ");
}

// Errors from api.js: ApiError (status, code, fields) or TransportError (network/timeout).
function isOfflineError(err) {
  return err?.name === "TransportError" || err?.code === "OFFLINE" || err?.status === 0;
}

function errorText(err) {
  if (isOfflineError(err)) return "No connection to SpareSetu right now. Your entries are kept. [कनेक्शन नहीं है — आपकी जानकारी सुरक्षित है]";
  if (err?.status === 409) return err.message || "This is not allowed in the current state. [अभी यह कार्रवाई संभव नहीं]";
  if (err?.status === 404) return "Not found. [नहीं मिला]";
  if (err?.status === 429) return "Too many requests. Wait a minute and try again. [बहुत अधिक अनुरोध — एक मिनट बाद कोशिश करें]";
  if (err?.status >= 500) return "SpareSetu has a problem right now. Try again shortly. [सिस्टम में समस्या — थोड़ी देर बाद कोशिश करें]";
  return err?.message || "Something went wrong. [कुछ गड़बड़ हुई]";
}

// Local snapshot loader used when the API does not serve a collection.
async function loadLocalJson(name) {
  const res = await fetch(new URL(`../data/${name}`, import.meta.url));
  if (!res.ok) throw new Error(`${name} ${res.status}`);
  return res.json();
}

async function loadCollection(path, file, keys) {
  try {
    return asArray(await API.get(path), keys);
  } catch {
    try {
      return asArray(await loadLocalJson(file), keys);
    } catch {
      return [];
    }
  }
}

/* ---------- portal controller ---------- */

class FactoryPortal {
  constructor(root) {
    this.root = root;
    this.abort = new AbortController();
    this.sig = { signal: this.abort.signal };
    this.ui = this.collectUi(root);
    ensureConsent(this.ui.form, "I agree SpareSetu may share this request and my factory name with suppliers that match the part. [मैं सहमत हूँ]");
    this.s = {
      factoryId: null,
      factories: new Map(),
      rate: null,                 // downtime_cost_per_hour_inr of the selected factory
      suppliers: new Map(),       // id -> display name
      partsCache: null,
      tab: "request",
      urgency: "line_down",
      selectedPart: null,
      candidates: [],
      activeIdx: -1,
      suggestSeq: 0,
      suggestTimer: null,
      activeRequestId: null,
      request: null,
      history: [],
      submitting: false,
      pendingKey: null,           // Idempotency-Key kept only while a network retry is possible
      pollTimer: null,
      clockTimer: null,
    };
  }

  collectUi(root) {
    const q = (sel) => root.querySelector(sel);
    const all = (sel) => Array.from(root.querySelectorAll(sel));
    return {
      offline: q("#offline-banner"),
      factorySelect: q("#factory-select"),
      factoryError: q("#factory-error"),
      factoryMeta: q("#factory-meta"),
      tabs: all("#factory-tabs [data-tab]"),
      panels: { request: q("#panel-request"), tracker: q("#panel-tracker"), history: q("#panel-history") },
      form: q("#request-form"),
      partSearch: q("#part-search"),
      suggestions: q("#part-suggestions"),
      partSelected: q("#part-selected"),
      partError: q("#part-error"),
      qty: q("#qty"),
      qtyError: q("#qty-error"),
      urgencyButtons: all("#urgency-group [data-urgency]"),
      urgencyError: q("#urgency-error"),
      stoppedAt: q("#stopped-at"),
      stoppedError: q("#stopped-error"),
      kpiElapsed: q("#kpi-elapsed"),
      kpiCost: q("#kpi-cost"),
      kpiRate: q("#kpi-rate"),
      submitBtn: q("#submit-btn"),
      submitAlert: q("#submit-alert"),
      lookupForm: q("#lookup-form"),
      lookupId: q("#lookup-id"),
      trackerAlert: q("#tracker-alert"),
      trackerNote: q("#tracker-note"),
      trackerSkeleton: q("#tracker-skeleton"),
      trackerEmpty: q("#tracker-empty"),
      trackerEmptyText: q("#tracker-empty-text"),
      trackerBody: q("#tracker-body"),
      trackerMeta: q("#tracker-meta"),
      trackerStatus: q("#tracker-status"),
      holdTimer: q("#hold-timer"),
      stepper: q("#stepper"),
      offersWrap: q("#offers-wrap"),
      offersBody: q("#offers-body"),
      offersEmpty: q("#offers-empty"),
      cancelBtn: q("#cancel-btn"),
      historyFilter: q("#status-filter"),
      historySort: q("#sort-order"),
      historyAlert: q("#history-alert"),
      historySkeleton: q("#history-skeleton"),
      historyEmpty: q("#history-empty"),
      historyEmptyText: q("#history-empty-text"),
      historyClear: q("#history-clear"),
      historyWrap: q("#history-wrap"),
      historyBody: q("#history-body"),
    };
  }

  setOffline(on) {
    showAlert(
      this.ui.offline,
      on ? "You are offline or SpareSetu is unreachable. Showing saved data where possible. [आप ऑफ़लाइन हैं — सहेजा गया डेटा दिख रहा है]" : "",
      "warn",
    );
  }

  init() {
    this.populateStatusFilter();
    this.bind();
    this.setOffline(API.isOffline());
    this.resetForm();
    this.setTab("request");
    this.s.clockTimer = setInterval(() => this.tick(), 1000);
    this.tick();
    this.loadSuppliers();
    this.loadFactories();
  }

  destroy() {
    this.abort.abort();
    this.stopPolling();
    clearInterval(this.s.clockTimer);
    clearTimeout(this.s.suggestTimer);
  }

  bind() {
    const { sig, ui } = this;
    ui.tabs.forEach((btn) => btn.addEventListener("click", () => this.setTab(btn.dataset.tab), sig));
    ui.factorySelect.addEventListener("change", () => this.onFactoryChange(true), sig);

    ui.partSearch.addEventListener("input", () => this.onPartInput(), sig);
    ui.partSearch.addEventListener("keydown", (e) => this.onPartKey(e), sig);
    ui.partSearch.addEventListener("blur", () => this.hideSuggestions(), sig);

    ui.urgencyButtons.forEach((btn) => btn.addEventListener("click", () => this.setUrgency(btn.dataset.urgency), sig));
    ui.qty.addEventListener("input", () => { this.touch(); this.clearFieldError("qty_needed"); }, sig);
    ui.stoppedAt.addEventListener("input", () => { this.clearFieldError("line_stopped_at"); this.tick(); }, sig);
    ui.form.addEventListener("submit", (e) => this.onSubmit(e), sig);

    ui.lookupForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const id = ui.lookupId.value.trim();
      if (!REQUEST_ID_RE.test(id)) {
        showAlert(ui.trackerAlert, "Enter a request ID like R-000123. [अनुरोध नंबर जैसे R-000123 लिखें]", "danger");
        return;
      }
      this.openTracker(id);
    }, sig);
    ui.cancelBtn.addEventListener("click", () => this.onCancel(), sig);

    ui.historyFilter.addEventListener("change", () => this.renderHistory(), sig);
    ui.historySort.addEventListener("change", () => this.renderHistory(), sig);
    ui.historyClear.addEventListener("click", () => { ui.historyFilter.value = "all"; this.renderHistory(); }, sig);
    window.addEventListener("sparesetu:offline-change", (e) => this.setOffline(Boolean(e.detail?.offline)), this.sig);
    ui.historyBody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-track]");
      if (btn) this.openTracker(btn.dataset.track);
    }, sig);
  }

  populateStatusFilter() {
    const select = this.ui.historyFilter;
    for (const [key, label] of Object.entries(STATUS_LABEL)) {
      const opt = el("option", label);
      opt.value = key;
      select.append(opt);
    }
  }

  /* ----- tabs ----- */

  setTab(name) {
    this.s.tab = name;
    this.ui.tabs.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === name)));
    for (const [key, panel] of Object.entries(this.ui.panels)) panel.hidden = key !== name;
    this.stopPolling();
    if (name === "tracker") {
      if (this.s.activeRequestId) this.loadRequest(this.s.activeRequestId);
      else this.showTrackerEmpty();
    }
    if (name === "history") this.loadHistory();
  }

  /* ----- factory picker and downtime clock ----- */

  async loadFactories() {
    const list = await loadCollection("/factories", "factories.json", ["factories", "items"]);
    list.filter((f) => f && f.id).forEach((f) => this.s.factories.set(f.id, f));
    if (!list.length) showAlert(this.ui.factoryError, "Factory list could not be loaded. [फैक्ट्री सूची लोड नहीं हुई]", "danger");

    const select = this.ui.factorySelect;
    select.replaceChildren(el("option", "Select your factory [अपनी फैक्ट्री चुनें]"));
    select.firstChild.value = "";
    for (const f of this.s.factories.values()) {
      const opt = el("option", `${f.name || f.id} · ${f.id}`);
      opt.value = f.id;
      select.append(opt);
    }
    const saved = readSaved();
    if (saved && this.s.factories.has(saved)) select.value = saved;
    this.onFactoryChange(false);
  }

  async loadSuppliers() {
    const list = await loadCollection("/suppliers", "suppliers.json", ["suppliers", "items"]);
    list.filter((s) => s && s.id).forEach((s) => this.s.suppliers.set(s.id, s.name || s.id));
    if (this.s.request) this.renderOffers(this.s.request);
  }

  onFactoryChange(userAction) {
    const id = this.ui.factorySelect.value || null;
    this.s.factoryId = id;
    this.touch();
    if (id) writeSaved(id);
    const f = id ? this.s.factories.get(id) : null;
    this.s.rate = f && Number.isFinite(f.downtime_cost_per_hour_inr) ? f.downtime_cost_per_hour_inr : null;

    this.ui.factoryMeta.textContent = f
      ? `${f.name || f.id} · ${f.cluster_id || "cluster not set"} · Downtime cost ${fmtRupees(this.s.rate)} per hour [प्रति घंटे उत्पादन नुकसान]`
      : "Pick your factory to see its downtime cost. [अपनी फैक्ट्री चुनें]";
    if (id) showAlert(this.ui.factoryError, "");
    else if (userAction) showAlert(this.ui.factoryError, "Choose your factory to continue. [आगे बढ़ने के लिए फैक्ट्री चुनें]", "warn");

    this.tick();
    if (this.s.tab === "history") this.loadHistory();
  }

  tick() {
    const start = parseLocalInput(this.ui.stoppedAt.value);
    const rate = this.s.rate;
    if (start === null) {
      this.ui.kpiElapsed.textContent = "—";
      this.ui.kpiCost.textContent = "—";
    } else {
      const ms = Math.max(0, Date.now() - start);
      this.ui.kpiElapsed.textContent = fmtHms(ms);
      this.ui.kpiCost.textContent = rate === null ? "—" : fmtRupees((ms / 3600000) * rate);
    }
    this.ui.kpiRate.textContent = rate === null ? "—" : `${fmtRupees(rate)}/hr`;
    this.tickHold();
  }

  /* ----- part search ----- */

  onPartInput() {
    this.touch();
    const { partSearch } = this.ui;
    if (this.s.selectedPart && partSearch.value !== this.s.selectedPart.canonical_name) this.clearSelectedPart();
    this.clearFieldError("part_query");
    clearTimeout(this.s.suggestTimer);
    const text = partSearch.value.trim();
    if (text.length < 2) {
      this.s.suggestSeq++;
      this.hideSuggestions();
      return;
    }
    this.s.suggestTimer = setTimeout(() => this.fetchSuggestions(text), SUGGEST_MS);
  }

  async localParts() {
    if (!this.s.partsCache) {
      this.s.partsCache = await loadCollection("/parts", "parts.json", ["parts", "items"]);
    }
    return this.s.partsCache;
  }

  async fetchSuggestions(text) {
    const seq = ++this.s.suggestSeq;
    let candidates;
    try {
      const body = await API.post("/parts/match", { text });
      candidates = normalizeCandidates(body);
    } catch {
      candidates = localPartMatch(text, await this.localParts());
    }
    if (seq !== this.s.suggestSeq) return;   // a newer keystroke superseded this one
    this.s.candidates = candidates;
    this.s.activeIdx = -1;
    this.renderSuggestions(candidates);
  }

  renderSuggestions(candidates) {
    const list = this.ui.suggestions;
    list.replaceChildren();
    if (!candidates.length) {
      const li = el("li", "No close match. Your words will be sent as typed. [कोई मेल नहीं — आपके शब्द भेजे जाएंगे]");
      li.setAttribute("role", "option");
      li.setAttribute("aria-disabled", "true");
      list.append(li);
    } else {
      candidates.forEach((c, i) => {
        const p = c.part;
        const li = document.createElement("li");
        li.id = `part-opt-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        const meta = [p.category, p.part_number, specSummary(p.spec)].filter(Boolean).join(" · ");
        const match = Number.isFinite(c.score) ? ` · match ${Math.round(c.score * 100)}%` : "";
        li.append(el("strong", p.canonical_name || p.id), el("small", `${meta}${match}`, "muted-note"));
        li.addEventListener("mousedown", (e) => { e.preventDefault(); this.pickSuggestion(i); }, this.sig);
        list.append(li);
      });
    }
    list.hidden = false;
    this.ui.partSearch.setAttribute("aria-expanded", "true");
  }

  hideSuggestions() {
    this.s.activeIdx = -1;
    this.ui.suggestions.hidden = true;
    this.ui.suggestions.replaceChildren();
    this.ui.partSearch.setAttribute("aria-expanded", "false");
    this.ui.partSearch.removeAttribute("aria-activedescendant");
  }

  onPartKey(e) {
    const open = !this.ui.suggestions.hidden && this.s.candidates.length > 0;
    if (!open) return;
    if (e.key === "ArrowDown") { e.preventDefault(); this.moveActive(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); this.moveActive(-1); }
    else if (e.key === "Enter" && this.s.activeIdx >= 0) { e.preventDefault(); this.pickSuggestion(this.s.activeIdx); }
    else if (e.key === "Escape") { e.preventDefault(); this.hideSuggestions(); }
  }

  moveActive(delta) {
    const n = this.s.candidates.length;
    let idx;
    if (this.s.activeIdx < 0) idx = delta > 0 ? 0 : n - 1;
    else idx = (this.s.activeIdx + delta + n) % n;
    this.s.activeIdx = idx;
    const items = Array.from(this.ui.suggestions.children);
    items.forEach((li, i) => li.setAttribute("aria-selected", String(i === idx)));
    this.ui.partSearch.setAttribute("aria-activedescendant", `part-opt-${idx}`);
  }

  pickSuggestion(i) {
    const part = this.s.candidates[i]?.part;
    if (!part) return;
    this.s.selectedPart = part;
    this.ui.partSearch.value = part.canonical_name || part.id;
    this.ui.partSelected.replaceChildren(el("small", `Selected [चुना गया]: ${part.canonical_name || part.id}${part.part_number ? ` · ${part.part_number}` : ""}`));
    this.hideSuggestions();
    this.clearFieldError("part_query");
  }

  clearSelectedPart() {
    this.s.selectedPart = null;
    this.ui.partSelected.replaceChildren(el("small", "No part chosen yet. [अभी कोई पार्ट नहीं चुना गया]", "muted-note"));
  }

  /* ----- urgency and form state ----- */

  setUrgency(u) {
    if (!URGENCY_LABEL[u]) return;
    this.s.urgency = u;
    this.ui.urgencyButtons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.urgency === u)));
    this.clearFieldError("urgency");
    this.touch();
  }

  // Any edit invalidates a pending retry key, so a changed form never reuses an old key.
  touch() {
    this.s.pendingKey = null;
  }

  resetForm() {
    const now = new Date();
    now.setSeconds(0, 0);
    this.ui.partSearch.value = "";
    this.ui.qty.value = "";
    this.ui.stoppedAt.value = toLocalInput(now);
    this.hideSuggestions();
    this.clearSelectedPart();
    this.setUrgency("line_down");
    this.clearAllFieldErrors();
    this.touch();
    this.tick();
  }

  /* ----- validation (inline, per field) ----- */

  validate() {
    const errors = {};
    const fid = this.s.factoryId;
    if (!fid) errors.factory_id = "Choose your factory first. [पहले अपनी फैक्ट्री चुनें]";

    const text = this.ui.partSearch.value.trim();
    if (text.length < 2) errors.part_query = "Enter at least 2 letters of the part name. [पार्ट का नाम कम से कम 2 अक्षर में लिखें]";
    else if (text.length > MAX_PART_CHARS) errors.part_query = `Keep the part name under ${MAX_PART_CHARS} characters. [पार्ट का नाम ${MAX_PART_CHARS} अक्षरों से छोटा रखें]`;

    const raw = this.ui.qty.value.trim();
    const qty = QTY_RE.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      errors.qty_needed = `Enter a whole number from 1 to ${MAX_QTY.toLocaleString("en-IN")}. [1 से ${MAX_QTY.toLocaleString("en-IN")} के बीच पूरी संख्या लिखें]`;
    }

    if (!URGENCY_LABEL[this.s.urgency]) errors.urgency = "Choose an urgency. [तात्कालिकता चुनें]";

    const at = parseLocalInput(this.ui.stoppedAt.value);
    const now = Date.now();
    if (at === null) errors.line_stopped_at = "Enter when the line stopped. [बताएं लाइन कब बंद हुई]";
    else if (at - now > FUTURE_SKEW_MS) errors.line_stopped_at = "The stop time cannot be in the future. [बंद होने का समय भविष्य का नहीं हो सकता]";
    else if (now - at > MAX_AGE_MS) errors.line_stopped_at = "That is more than 30 days ago. Check the date. [यह 30 दिन से पुराना है, तारीख जांचें]";

    const payload = {
      factory_id: fid,
      part_query: text,   // the API resolves the part from this text; it does not accept a part_id field
      qty_needed: qty,
      urgency: this.s.urgency,
    };
    return { errors, payload };
  }

  fieldInput(key) {
    const u = this.ui;
    return {
      factory_id: u.factorySelect,
      part_query: u.partSearch,
      part_id: u.partSearch,
      qty_needed: u.qty,
      urgency: u.urgencyButtons[0],
      line_stopped_at: u.stoppedAt,
    }[key] || null;
  }

  setFieldError(key, msg) {
    const target = this.ui[this.targetKey(key)];
    if (!target) return false;
    showAlert(target, msg, "danger");
    this.fieldInput(key)?.setAttribute("aria-invalid", "true");
    return true;
  }

  targetKey(key) {
    return {
      factory_id: "factoryError",
      part_query: "partError",
      part_id: "partError",
      qty_needed: "qtyError",
      urgency: "urgencyError",
      line_stopped_at: "stoppedError",
    }[key];
  }

  clearFieldError(key) {
    const target = this.ui[this.targetKey(key)];
    if (target) showAlert(target, "");
    this.fieldInput(key)?.removeAttribute("aria-invalid");
  }

  clearAllFieldErrors() {
    FIELD_ORDER.forEach((k) => this.clearFieldError(k));
  }

  // Returns messages that do not map to a field, so they can go to the form-level alert.
  showFieldErrors(map) {
    const unmapped = [];
    for (const [key, raw] of Object.entries(map || {})) {
      const text = Array.isArray(raw) ? raw.join(" ") : String(raw);
      if (!this.setFieldError(key, text)) unmapped.push(`${key}: ${text}`);
    }
    return unmapped;
  }

  focusFirst(errors) {
    const first = FIELD_ORDER.find((k) => errors[k]);
    if (!first) return;
    const node = {
      factory_id: this.ui.factorySelect,
      part_query: this.ui.partSearch,
      qty_needed: this.ui.qty,
      urgency: this.ui.urgencyButtons[0],
      line_stopped_at: this.ui.stoppedAt,
    }[first];
    node?.focus();
  }

  setSubmitting(on) {
    this.s.submitting = on;
    this.ui.submitBtn.disabled = on;
    this.ui.submitBtn.textContent = on ? "Sending… [भेजा जा रहा है]" : "Raise request [अनुरोध भेजें]";
    this.ui.form.setAttribute("aria-busy", String(on));
  }

  /* ----- submit (Idempotency-Key per submit, reused only for a safe retry) ----- */

  async onSubmit(event) {
    event.preventDefault();
    if (this.s.submitting) return;
    if (!requireConsent(this.ui.form)) return;
    const { errors, payload } = this.validate();
    this.clearAllFieldErrors();
    if (Object.keys(errors).length) {
      this.showFieldErrors(errors);
      this.focusFirst(errors);
      showAlert(this.ui.submitAlert, "");
      return;
    }
    showAlert(this.ui.submitAlert, "");
    this.s.pendingKey = this.s.pendingKey || newKey();
    const key = this.s.pendingKey;
    this.setSubmitting(true);
    try {
      const req = await API.post("/requests", payload, { "Idempotency-Key": key, ...CONSENT_HEADERS });
      this.s.pendingKey = null;
      this.resetForm();
      this.s.history = [];   // history is stale now; reloaded on next visit
      const id = req && req.id;
      if (!id) throw new Error("Server did not return a request ID.");
      this.openTracker(id, "Request created. We are searching nearby stock. [अनुरोध बन गया — पास का स्टॉक खोजा जा रहा है]");
    } catch (err) {
      if (isOfflineError(err)) {
        // Keep the key: pressing Raise again repeats the same request safely.
        showAlert(this.ui.submitAlert, "Connection lost. Your entries are kept. Press Raise again; the retry is safe. [कनेक्शन टूटा — फिर से दबाएं, दोबारा भेजना सुरक्षित है]", "warning");
      } else {
        this.s.pendingKey = null;
        const fields = err?.fields || {};
        const unmapped = this.showFieldErrors(fields);
        const needsNote = unmapped.length > 0 || Object.keys(fields).length === 0;
        const text = needsNote ? [errorText(err), ...unmapped].join(" ") : "";
        showAlert(this.ui.submitAlert, text, "danger");
      }
    } finally {
      this.setSubmitting(false);
    }
  }

  /* ----- tracker ----- */

  openTracker(id, message = "") {
    this.s.activeRequestId = id;
    this.ui.lookupId.value = id;
    this.setTab("tracker");
    if (message) showAlert(this.ui.trackerAlert, message, "success");
  }

  showTrackerEmpty() {
    this.ui.trackerEmpty.hidden = false;
    this.ui.trackerBody.hidden = true;
    this.ui.trackerSkeleton.hidden = true;
  }

  stopPolling() {
    clearTimeout(this.s.pollTimer);
    this.s.pollTimer = null;
  }

  async loadRequest(id, quiet = false) {
    this.stopPolling();
    if (this.s.tab !== "tracker" || this.s.activeRequestId !== id) return;
    if (!quiet) {
      this.ui.trackerEmpty.hidden = true;
      this.ui.trackerBody.hidden = true;
      this.ui.trackerSkeleton.hidden = false;
      showAlert(this.ui.trackerAlert, "");
    }
    try {
      const req = await API.get(`/requests/${encodeURIComponent(id)}`);
      if (this.s.activeRequestId !== id || this.s.tab !== "tracker") return;
      this.renderTracker(req);
      if (!TERMINAL.includes(req.status)) {
        this.s.pollTimer = setTimeout(() => this.loadRequest(id, true), POLL_MS);
      }
    } catch (err) {
      if (this.s.activeRequestId !== id || this.s.tab !== "tracker") return;
      this.ui.trackerSkeleton.hidden = true;
      if (err?.status === 404) {
        this.s.activeRequestId = null;
        this.s.request = null;
        this.ui.trackerEmptyText.textContent = "No request with this ID. Check the number. [इस नंबर का अनुरोध नहीं मिला]";
        this.showTrackerEmpty();
        return;
      }
      showAlert(this.ui.trackerAlert, errorText(err), "danger");
      if (this.s.request && this.s.request.id === id) {
        this.ui.trackerBody.hidden = false;
      } else {
        this.showTrackerEmpty();
      }
      this.s.pollTimer = setTimeout(() => this.loadRequest(id, true), POLL_MS);
    }
  }

  renderTracker(req) {
    this.s.request = req;
    const ui = this.ui;
    ui.trackerEmpty.hidden = true;
    ui.trackerSkeleton.hidden = true;
    ui.trackerBody.hidden = false;
    ui.trackerMeta.textContent = `${req.id} · ${req.part_query || "—"} · Qty ${req.qty_needed ?? "—"} · ${URGENCY_LABEL[req.urgency] || req.urgency || "—"}`;
    ui.trackerStatus.replaceChildren(badge(req.status, STATUS_LABEL), document.createTextNode(` Updated ${fmtTime(req.updated_at)}`));

    this.renderStepper(req);
    const note = SIDE_NOTE[req.status];
    showAlert(ui.trackerNote, note ? note.text : "", note ? note.tone : "info");
    this.renderOffers(req);
    ui.cancelBtn.disabled = NO_CANCEL.includes(req.status);
    this.tickHold();
  }

  renderStepper(req) {
    const history = Array.isArray(req.history) ? req.history : [];
    const shown = Object.prototype.hasOwnProperty.call(SIDE_DISPLAY, req.status) ? SIDE_DISPLAY[req.status] : req.status;
    const curIdx = shown ? STEPS.indexOf(shown) : -1;
    const isAlert = req.status in SIDE_NOTE && req.status !== "cancelled";
    const ol = this.ui.stepper;
    ol.replaceChildren();
    STEPS.forEach((step, idx) => {
      const li = el("li", undefined, "step");
      if (curIdx >= 0 && idx < curIdx) li.classList.add("is-done");
      if (idx === curIdx) {
        li.classList.add(isAlert ? "is-alert" : "is-current");
        li.setAttribute("aria-current", "step");
      }
      li.dataset.step = step;
      li.append(el("span", STATUS_LABEL[step], "step-label"), el("small", this.stepTime(step, req, history), "muted-note"));
      ol.append(li);
    });
  }

  stepTime(step, req, history) {
    let latest = null;
    for (const h of history) {
      if (h && h.to === step && (!latest || timeOf(h.at) >= timeOf(latest.at))) latest = h;
    }
    if (latest) return fmtTime(latest.at);
    if (step === "open" && req.created_at) return fmtTime(req.created_at);
    return "—";
  }

  supplierName(id) {
    return this.s.suppliers.get(id) || `Supplier ${id}`;
  }

  renderOffers(req) {
    const ui = this.ui;
    const offers = (Array.isArray(req.offers) ? req.offers : []).slice().sort(compareOffers);
    ui.offersBody.replaceChildren();
    offers.forEach((o, i) => {
      const tr = document.createElement("tr");
      if (i === 0) tr.dataset.best = "true";
      const rank = i === 0 ? "1 · Best [सबसे अच्छा]" : String(i + 1);
      const stateTd = document.createElement("td");
      stateTd.append(badge(o.state, OFFER_LABEL));
      tr.append(
        cell(rank),
        cell(this.supplierName(o.supplier_id)),
        cell(fmtNum(o.distance_km, 1, " km")),
        cell(fmtNum(o.eta_hours, 1, " h")),
        cell(o.qty ?? "—"),
        cell(Number.isFinite(o.price_inr) ? fmtRupees(o.price_inr) : "—"),
        cell(fmtNum(o.score, 2)),
        stateTd,
      );
      ui.offersBody.append(tr);
    });
    ui.offersWrap.hidden = offers.length === 0;
    ui.offersEmpty.hidden = offers.length > 0;
    ui.offersEmpty.replaceChildren(el("p", req.status === "no_match"
      ? "No supplier within radius yet. We will retry when new stock appears. [पास में कोई आपूर्तिकर्ता नहीं — नया स्टॉक आने पर फिर खोजेंगे]"
      : "No offers yet. We are checking nearby suppliers and dealers. [अभी कोई प्रस्ताव नहीं — पास के आपूर्तिकर्ता जांचे जा रहे हैं]", "empty-state-text"));
  }

  tickHold() {
    const req = this.s.request;
    const h = this.ui.holdTimer;
    const end = req && req.hold_expires_at ? Date.parse(req.hold_expires_at) : NaN;
    if (!req || req.status !== "held" || !Number.isFinite(end)) {
      h.hidden = true;
      return;
    }
    const left = end - Date.now();
    h.hidden = false;
    h.textContent = left > 0
      ? `Supplier is holding the stock for you. Hold ends in ${fmtHms(left)}. [स्टॉक आपके लिए रोका गया है — समय: ${fmtHms(left)}]`
      : "Hold time ended. We are checking the next supplier. [रोक का समय खत्म — अगला आपूर्तिकर्ता देखा जा रहा है]";
  }

  async onCancel() {
    const req = this.s.request;
    if (!req || NO_CANCEL.includes(req.status)) return;
    if (!window.confirm("Cancel this request? [क्या आप यह अनुरोध रद्द करना चाहते हैं?]")) return;
    this.ui.cancelBtn.disabled = true;
    try {
      await API.post(`/requests/${encodeURIComponent(req.id)}/transition`, {
        to: "cancelled",
        actor: `factory:${this.s.factoryId || "unknown"}`,
        note: "Cancelled from factory portal",
      });
      showAlert(this.ui.trackerAlert, "Request cancelled. [अनुरोध रद्द कर दिया गया]", "info");
      await this.loadRequest(req.id, true);
      this.loadHistory();
    } catch (err) {
      showAlert(this.ui.trackerAlert, errorText(err), "danger");
      this.ui.cancelBtn.disabled = NO_CANCEL.includes(this.s.request?.status);
    }
  }

  /* ----- history ----- */

  async localRequests(fid) {
    try {
      const list = asArray(await loadLocalJson("requests.json"), ["requests", "items"]);
      return list.filter((r) => r && r.factory_id === fid);
    } catch {
      return [];
    }
  }

  async loadHistory() {
    const ui = this.ui;
    const fid = this.s.factoryId;
    showAlert(ui.historyAlert, "");
    if (!fid) {
      this.s.history = [];
      this.renderHistory();
      return;
    }
    ui.historyEmpty.hidden = true;
    ui.historyWrap.hidden = true;
    ui.historySkeleton.hidden = false;
    try {
      const body = await API.get(`/requests?factory_id=${encodeURIComponent(fid)}`);
      if (fid !== this.s.factoryId) return;
      this.s.history = asArray(body, ["requests", "items"]);
    } catch (err) {
      if (fid !== this.s.factoryId) return;
      this.s.history = await this.localRequests(fid);
      showAlert(ui.historyAlert, `${errorText(err)} Showing saved records. [सहेजे गए रिकॉर्ड दिख रहे हैं]`, "warning");
    } finally {
      ui.historySkeleton.hidden = true;
    }
    this.renderHistory();
  }

  renderHistory() {
    const ui = this.ui;
    const filter = ui.historyFilter.value;
    const order = ui.historySort.value;
    const all = this.s.history;
    const rows = all
      .filter((r) => r && (filter === "all" || r.status === filter))
      .sort((a, b) => {
        const d = timeOf(a.created_at) - timeOf(b.created_at);
        return order === "oldest" ? d : -d;
      });

    ui.historyBody.replaceChildren(...rows.map((r) => this.historyRow(r)));
    ui.historyWrap.hidden = rows.length === 0;
    ui.historyEmpty.hidden = rows.length > 0;

    let msg = "";
    let showClear = false;
    if (!this.s.factoryId) msg = "Pick your factory to see its requests. [पहले अपनी फैक्ट्री चुनें]";
    else if (!all.length) msg = "No requests yet. Raise one from New request. [अभी कोई अनुरोध नहीं है]";
    else if (!rows.length) { msg = "No requests match this status. [इस स्थिति का कोई अनुरोध नहीं]"; showClear = true; }
    ui.historyEmptyText.textContent = msg;
    ui.historyClear.hidden = !showClear;
  }

  historyRow(r) {
    const tr = document.createElement("tr");
    const actionTd = document.createElement("td");
    const btn = el("button", "Track [देखें]", "btn");
    btn.type = "button";
    btn.dataset.track = r.id;
    btn.setAttribute("aria-label", `Track request ${r.id} [अनुरोध ${r.id} देखें]`);
    actionTd.append(btn);
    const statusTd = document.createElement("td");
    statusTd.append(badge(r.status, STATUS_LABEL));
    tr.append(
      cell(r.id),
      cell(r.part_query || "—"),
      cell(r.qty_needed ?? "—"),
      cell(URGENCY_LABEL[r.urgency] || r.urgency || "—"),
      statusTd,
      cell(fmtTime(r.created_at)),
      cell(fmtTime(r.updated_at)),
      actionTd,
    );
    return tr;
  }
}

/* ---------- mounting ---------- */

const mounted = new WeakMap();

// Mounts the portal into `root` (default #factory-root). Calling again on the same root
// tears down the previous instance first. Returns an unmount function.
export function mountFactory(root = document.getElementById("factory-root")) {
  if (!root) return () => {};
  mounted.get(root)?.destroy();
  const portal = new FactoryPortal(root);
  mounted.set(root, portal);
  portal.init();
  return () => {
    portal.destroy();
    if (mounted.get(root) === portal) mounted.delete(root);
  };
}

// Standalone page: mount on load. When loaded by the router, the router calls mountFactory itself.
if (document.getElementById("factory-root")) {
  mountFactory(document.getElementById("factory-root"));
}
