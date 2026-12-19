// Formatting and small data helpers for the factory and supplier portals.
// Dynamic values are rendered by React as text, never as HTML.

export function newKey() {
  if (globalThis.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function timeOf(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

export function fmtTime(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  return new Date(t).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function fmtRupees(n) {
  return Number.isFinite(n) ? `₹${Math.round(n).toLocaleString("en-IN")}` : "—";
}

/** hh:mm:ss */
export function fmtHms(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((x) => String(x).padStart(2, "0")).join(":");
}

/** "2h 05m 09s" when over an hour, otherwise "05:09". */
export function fmtCountdown(ms) {
  if (ms <= 0) return "Expired";
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}h ${pad(m)}m ${pad(s)}s` : `${pad(m)}:${pad(s)}`;
}

export function fmtNum(x, digits, unit = "") {
  return Number.isFinite(x) ? `${x.toFixed(digits)}${unit}` : "—";
}

export function toLocalInput(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

export function parseLocalInput(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/** Accepts a bare array or an object keyed by one of `keys` (the API returns both `items` and the collection name). */
export function asArray(body, keys) {
  if (Array.isArray(body)) return body;
  for (const k of keys) if (body && Array.isArray(body[k])) return body[k];
  return [];
}

/** Best offer first: higher score, then shorter ETA. */
export function compareOffers(a, b) {
  const sa = Number.isFinite(a.score) ? a.score : -1;
  const sb = Number.isFinite(b.score) ? b.score : -1;
  if (sa !== sb) return sb - sa;
  const ea = Number.isFinite(a.eta_hours) ? a.eta_hours : Infinity;
  const eb = Number.isFinite(b.eta_hours) ? b.eta_hours : Infinity;
  return ea < eb ? -1 : ea > eb ? 1 : 0;
}

export function specSummary(spec) {
  if (!spec || typeof spec !== "object") return "";
  return Object.entries(spec).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(", ");
}

/** Shows only the last two digits of a phone number. The server masks too; this is a second guard. */
export function maskPhone(value) {
  if (value === null || value === undefined || value === "") return "";
  const digits = String(value).replace(/\D/g, "");
  if (digits.length < 3) return "••";
  return `•••••••${digits.slice(-2)}`;
}

export const STALE_DAYS = 7;

export function isStale(item, now = Date.now()) {
  const observed = Date.parse(item.observed_at || item.created_at || "");
  const expires = Date.parse(item.expires_at || "");
  if (!Number.isNaN(expires) && expires < now) return true;
  if (Number.isNaN(observed)) return false;
  return now - observed > STALE_DAYS * 86400000;
}
