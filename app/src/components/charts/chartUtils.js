// Shared constants and helpers for the hand-written SVG charts.
import "../../styles/charts.css";

export const PALETTE = ["#6d28d9", "#b45309", "#a78bfa", "#b91c1c", "#d97706", "#c4b5fd", "#4c1d95", "#5b4e7a"];
export const GRID = "#ddd3f5";
export const INK = "#1e1433";
export const MUTED = "#5b4e7a";

export function isNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

export function fmt(n, decimals) {
  if (!isNum(n)) return "–";
  const d = decimals ?? (Number.isInteger(n) ? 0 : 1);
  return n.toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: 0 });
}

/** Rounds a positive value up to a 1, 2, 5 or 10 step so axis labels read cleanly. */
export function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nf * p;
}

export function truncate(s, n) {
  const str = String(s ?? "");
  return str.length > n ? str.slice(0, n - 1) + "…" : str;
}
