// The API wraps list responses as { items: [...], <collection>: [...] }. Accept either, and fail loudly
// when the shape is not what the page expects, instead of rendering an empty page as if it were data.
import { get } from "./api.js";

export const LOAD_TIMEOUT_MS = 15000;

export function listOf(payload, key, path) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.items)) return payload.items;
  if (payload && Array.isArray(payload[key])) return payload[key];
  throw new Error(`Unexpected response from ${path}.`);
}

export function objectOf(payload, path) {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload;
  throw new Error(`Unexpected response from ${path}.`);
}

// One GET with a timeout. Failures name the endpoint, so the error state says what did not answer.
async function call(path, query) {
  try {
    return await get(path, { query, signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
  } catch (err) {
    if (err?.name === "TimeoutError") throw new Error(`${path} did not answer within ${LOAD_TIMEOUT_MS / 1000} s.`);
    if (err instanceof TypeError) throw new Error(`Could not reach ${path}.`);
    throw err;
  }
}

/** GET a list collection and return its rows. */
export async function getList(path, key, query) {
  return listOf(await call(path, query), key, path);
}

/** GET a single-object payload such as /metrics/ops. */
export async function getObject(path, query) {
  return objectOf(await call(path, query), path);
}
