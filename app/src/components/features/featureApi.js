// Shared helpers for the feature pages. Every feature call goes through the live
// API client in lib/api.js under /api/v1/features/<segment>/...
import { ApiError, get, post } from "../../lib/api.js";

/** Short, honest sentence for any failed feature call. Never fakes data. */
export function describeError(err, fallback = "Something went wrong. Try again.") {
  if (err instanceof ApiError) {
    const inner = err.body && typeof err.body === "object" ? err.body.error : null;
    if (inner && typeof inner.message === "string" && inner.message) return inner.message;
    if (err.status === 404) return "Not found.";
    if (err.status === 400 || err.status === 422) return "Check the values you entered and try again.";
    if (err.status >= 500) return "The service is unavailable right now. Try again shortly.";
    return err.message || fallback;
  }
  if (err instanceof TypeError) return "Cannot reach the API right now. Try again in a moment.";
  return err && err.message ? err.message : fallback;
}

/** Machine-readable error code from a feature error body, when the server sent one. */
export function errorCode(err) {
  return err instanceof ApiError && err.body && err.body.error ? err.body.error.code : undefined;
}

export function isAbort(err) {
  return Boolean(err) && err.name === "AbortError";
}

/** A static host can answer an API path with HTML. Treat anything that is not a JSON object as an error. */
export function expectObject(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("The service returned an unexpected response.");
  }
  return body;
}

/** GET /api/v1/features/<segment><path> */
export function featureGet(segment, path, opts = {}) {
  return get(`/features/${segment}${path}`, opts).then(expectObject);
}

/** POST /api/v1/features/<segment><path> */
export function featurePost(segment, path, body, opts = {}) {
  return post(`/features/${segment}${path}`, body, opts).then(expectObject);
}

/** Number with fixed digits, or an en dash when the value is not a finite number. */
export function fmtNum(n, digits = 0) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "–";
  return n.toLocaleString("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/** Empty string to null, otherwise a finite number or null. */
export function numberOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
