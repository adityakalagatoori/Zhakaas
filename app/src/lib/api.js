// Live API client. Every call goes to the FastAPI backend under /api/v1.
// There is no bundled-JSON fallback: a failed call throws ApiError.

export const API_BASE = "/api/v1";

/** Header the backend requires on POST /requests and POST /stock/import. */
export const CONSENT_HEADERS = Object.freeze({ "X-Consent": "true" });

/**
 * Error from any API call.
 * status 0 means the request never reached the server (network down or unreachable).
 * code and fields come from the backend body: { error: { code, message, fields } }.
 */
export class ApiError extends Error {
  constructor(status, message, body = null, code = null, fields = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.code = code;
    this.fields = fields || {};
  }
}

export const isNetworkError = (err) => err instanceof ApiError && err.status === 0;

function buildUrl(path, query) {
  let url = API_BASE + path;
  if (query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") params.append(key, String(value));
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

/**
 * Core request helper.
 * @param {string} method HTTP method
 * @param {string} path path under /api/v1, e.g. "/requests"
 * @param {{ body?: unknown, consent?: boolean, query?: Record<string, unknown>, signal?: AbortSignal, headers?: Record<string, string> }} [opts]
 */
export async function request(method, path, { body, consent = false, query, signal, headers: extra } = {}) {
  const headers = { Accept: "application/json", ...(extra || {}) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (consent) Object.assign(headers, CONSENT_HEADERS);

  let res;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    throw new ApiError(0, "No connection to SpareSetu right now. Your entries are kept.", null, "network");
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const error = data && typeof data === "object" && data.error && typeof data.error === "object" ? data.error : null;
    const detail = data && typeof data === "object" ? data.detail : null;
    let message;
    if (error && typeof error.message === "string") message = error.message;
    else if (typeof detail === "string") message = detail;
    else message = `Request failed: ${method} ${path} (${res.status})`;
    throw new ApiError(res.status, message, data, error?.code ?? null, error?.fields ?? {});
  }
  return data;
}

/** GET helper. opts: { query, signal, consent, headers } */
export const get = (path, opts = {}) => request("GET", path, opts);

/** POST helper. opts: { consent, signal, query, headers } */
export const post = (path, body, opts = {}) => request("POST", path, { ...opts, body });

/** DELETE helper. opts: { consent, signal, query, headers } */
export const del = (path, opts = {}) => request("DELETE", path, opts);
