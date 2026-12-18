/*
 * SpareSetu API client. Exposes window.SpareSetuAPI (and the same object as an ES module export).
 *
 *   get(path)                  -> parsed JSON
 *   post(path, body, headers)  -> parsed JSON (headers is an optional object, e.g. {"Idempotency-Key": "..."})
 *   getText(url)               -> text of a static file, e.g. "views/home.html" (used by the shell)
 *   isOffline()                -> true while the last call could not reach the API
 *
 * Every request has a 6 second timeout.
 * GET falls back to web/data/<collection>.json (clusters, factories, suppliers, parts, requests) when the
 * API is unreachable (network error, timeout or 5xx). Path query params (q, status, cluster_id, ...) and
 * /<collection>/<id> lookups are applied to the snapshot. A window event "sparesetu:offline-change" with
 * detail {offline: boolean} is dispatched so the shell can show the "offline demo data" banner.
 * POST cannot be served from snapshots: it rejects with ApiError code "OFFLINE" and retryable = true.
 * API errors (4xx) are never masked by the fallback; they throw ApiError with the contract error shape.
 */

const API_BASE = (window.SPARESETU_API_BASE || "/api/v1").replace(/\/+$/, "");
const TIMEOUT_MS = 6000;
const DATA_DIR = new URL("../data/", import.meta.url);
const SNAPSHOT_COLLECTIONS = new Set(["clusters", "factories", "suppliers", "parts", "requests"]);

export class ApiError extends Error {
  constructor(status, code, message, fields = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.retryable = false;
  }
}

class TransportError extends Error {
  constructor(reason) {
    super(reason === "timeout" ? "Request timed out" : "Network error");
    this.name = "TransportError";
    this.reason = reason;
  }
}

let offline = false;
function setOffline(value) {
  if (value === offline) return;
  offline = value;
  window.dispatchEvent(new CustomEvent("sparesetu:offline-change", { detail: { offline: value } }));
}

function startTimer() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

function checkPath(path) {
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new TypeError(`API path must start with "/": ${path}`);
  }
}

function isServiceFailure(err) {
  return err instanceof TransportError || (err instanceof ApiError && err.status >= 500);
}

async function send(method, path, body, headers = {}) {
  checkPath(path);
  const reqHeaders = { Accept: "application/json", ...headers };
  const init = { method, headers: reqHeaders };
  if (body !== undefined) {
    reqHeaders["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const timer = startTimer();
  try {
    const res = await fetch(API_BASE + path, { ...init, signal: timer.signal });
    const text = await res.text();
    let json = null;
    let parseFailed = false;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        parseFailed = true;
      }
    }
    if (!res.ok) {
      const err = json && json.error ? json.error : {};
      throw new ApiError(
        res.status,
        err.code || `HTTP_${res.status}`,
        err.message || res.statusText || "Request failed",
        err.fields || {}
      );
    }
    if (parseFailed) throw new ApiError(res.status, "BAD_RESPONSE", "Server returned invalid JSON");
    return json;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new TransportError(err && err.name === "AbortError" ? "timeout" : "network");
  } finally {
    timer.done();
  }
}

/* ---------- Offline snapshots ---------- */

const snapshots = new Map();

function loadSnapshot(collection) {
  if (!snapshots.has(collection)) {
    const promise = (async () => {
      const timer = startTimer();
      try {
        const res = await fetch(new URL(`${collection}.json`, DATA_DIR), {
          signal: timer.signal,
          cache: "no-cache",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const rows = Array.isArray(data) ? data : data && Array.isArray(data[collection]) ? data[collection] : null;
        if (!rows) throw new Error("unexpected snapshot shape");
        return rows;
      } catch {
        snapshots.delete(collection);
        throw new ApiError(503, "OFFLINE_NO_DATA", `Offline copy of ${collection} is unavailable`);
      } finally {
        timer.done();
      }
    })();
    snapshots.set(collection, promise);
  }
  return snapshots.get(collection);
}

function rowMatches(row, params) {
  for (const [key, value] of params) {
    if (value === "") continue;
    if (key === "q") {
      if (!JSON.stringify(row).toLowerCase().includes(value.toLowerCase())) return false;
      continue;
    }
    if (row[key] === undefined) continue;
    if (String(row[key]) !== value) return false;
  }
  return true;
}

async function fallbackGet(path) {
  const url = new URL(path, "http://offline.local");
  const [collection, id, extra] = url.pathname.split("/").filter(Boolean);
  if (!SNAPSHOT_COLLECTIONS.has(collection) || extra !== undefined) {
    throw new ApiError(503, "OFFLINE_NO_FALLBACK", `No offline copy of ${url.pathname}`);
  }
  const rows = await loadSnapshot(collection);
  if (id !== undefined) {
    const wanted = decodeURIComponent(id);
    const row = rows.find((r) => r && r.id === wanted);
    if (!row) throw new ApiError(404, "NOT_FOUND", `${collection} ${wanted} is not in offline data`);
    return row;
  }
  return rows.filter((row) => row && rowMatches(row, url.searchParams));
}

/* ---------- Public API ---------- */

async function get(path) {
  try {
    const data = await send("GET", path);
    setOffline(false);
    return data;
  } catch (err) {
    if (!isServiceFailure(err)) throw err;
    setOffline(true);
    return fallbackGet(path);
  }
}

async function post(path, body, headers = {}) {
  try {
    const data = await send("POST", path, body, headers);
    setOffline(false);
    return data;
  } catch (err) {
    if (!isServiceFailure(err)) throw err;
    setOffline(true);
    const e = new ApiError(
      0,
      "OFFLINE",
      "Could not confirm that SpareSetu received the request. Retrying with the same Idempotency-Key is safe."
    );
    e.retryable = true;
    throw e;
  }
}

async function getText(url) {
  const timer = startTimer();
  try {
    const res = await fetch(url, { signal: timer.signal, cache: "no-cache" });
    if (!res.ok) throw new ApiError(res.status, `HTTP_${res.status}`, `Could not load ${url}`);
    return await res.text();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new TransportError(err && err.name === "AbortError" ? "timeout" : "network");
  } finally {
    timer.done();
  }
}

/* ---------- Consent ----------
 * The API refuses to create a request or import stock unless the caller sends `X-Consent: true`.
 * ensureConsent(form, text) adds a required checkbox to the form (once). requireConsent(form) returns
 * true only when it is ticked, and otherwise shows the inline message. CONSENT_HEADERS is sent only
 * after that check passes, so the header always reflects a ticked box.
 */
export const CONSENT_HEADERS = Object.freeze({ "X-Consent": "true" });

export function ensureConsent(form, text) {
  if (!form || form.querySelector("[data-consent-box]")) return;
  const wrap = document.createElement("div");
  wrap.className = "consent-field";
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.name = "consent";
  box.dataset.consentBox = "";
  const span = document.createElement("span");
  span.textContent = text;
  label.append(box, " ", span);
  const note = document.createElement("p");
  note.className = "alert alert-danger";
  note.setAttribute("role", "alert");
  note.dataset.consentError = "";
  note.hidden = true;
  box.addEventListener("change", () => { note.hidden = true; });
  wrap.append(label, note);
  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.before(wrap);
  else form.append(wrap);
}

export function requireConsent(form) {
  const box = form && form.querySelector("[data-consent-box]");
  if (!box || box.checked) return true;
  const note = form.querySelector("[data-consent-error]");
  if (note) {
    note.textContent = "Please tick the consent box before continuing. [आगे बढ़ने से पहले सहमति दें]";
    note.hidden = false;
  }
  box.focus();
  return false;
}

export const SpareSetuAPI = Object.freeze({
  get,
  post,
  getText,
  CONSENT_HEADERS,
  isOffline: () => offline,
  ApiError,
  API_BASE,
});

window.SpareSetuAPI = SpareSetuAPI;
export default SpareSetuAPI;
