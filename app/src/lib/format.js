// Shared number, date and statistics helpers for the Ops and Map pages.
// Everything here is pure: no fetching, no DOM.

export const DAY_MS = 864e5;

/** Parses an ISO timestamp to epoch ms, or null when it cannot be read. */
export function toMs(value) {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

/** Coerces numbers and numeric strings to a finite number, else null. */
export function num(value) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function fmtNum(n, digits = 0) {
  if (n == null || !Number.isFinite(n)) return "–";
  return n.toLocaleString("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function fmtInr(n) {
  if (n == null || !Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e7) return "₹" + (n / 1e7).toFixed(2) + " Cr";
  if (a >= 1e5) return "₹" + (n / 1e5).toFixed(2) + " L";
  return "₹" + Math.round(n).toLocaleString("en-IN");
}

export function fmtHours(h) {
  return h == null || !Number.isFinite(h) ? "–" : fmtNum(h, 1) + " h";
}

export function startOfUtcDay(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/** YYYY-MM-DD in UTC. */
export function dayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The `days` UTC day keys ending at the anchor day, oldest first. */
export function dayList(anchorMs, days) {
  const out = [];
  const start = startOfUtcDay(anchorMs);
  for (let i = days - 1; i >= 0; i--) out.push(dayKey(start - i * DAY_MS));
  return out;
}

/** YYYY-MM-DD HH:MM in UTC, for table cells. */
export function fmtDateTime(ms) {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}
