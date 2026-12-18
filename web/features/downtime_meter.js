/*
 * Live Downtime Cost Meter. Export: mountDowntimeMeter(root) -> { unmount(), refresh() }.
 *
 * Fetches GET /api/v1/features/downtime/{factory_id}?stopped_at=...&target_hours=...
 * then ticks locally every second from the server's rate and stop time, so the rupee counter
 * moves smoothly without polling. Re-syncs from the server every 60 seconds.
 * All text is written with textContent (no innerHTML from server data).
 */

const API_BASE = (window.SPARESETU_API_BASE || "/api/v1").replace(/\/+$/, "");
const ENDPOINT = `${API_BASE}/features/downtime`;
const SYNC_MS = 60000;
const TICK_MS = 1000;
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inrPrecise = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function toLocalInputValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildShell(root) {
  root.classList.add("dm-root");
  root.textContent = "";

  const card = el("section", "clay dm-card");
  card.setAttribute("aria-labelledby", "dm-title");

  const head = el("header", "dm-head");
  const titleWrap = el("div");
  titleWrap.append(el("p", "dm-eyebrow", "Live downtime"), el("h2", "dm-title", "Downtime Cost Meter"));
  titleWrap.querySelector(".dm-title").id = "dm-title";
  const live = el("span", "dm-live", "Idle");
  live.setAttribute("aria-live", "polite");
  head.append(titleWrap, live);

  const form = el("form", "dm-form");
  const idField = el("label", "dm-field");
  idField.append(el("span", null, "Factory ID"));
  const idInput = el("input", "clay-input");
  idInput.type = "text";
  idInput.value = "F-001";
  idInput.maxLength = 64;
  idInput.required = true;
  idInput.name = "factory_id";
  idField.append(idInput);

  const stopField = el("label", "dm-field");
  stopField.append(el("span", null, "Line stopped at (local time)"));
  const stopInput = el("input", "clay-input");
  stopInput.type = "datetime-local";
  stopInput.name = "stopped_at";
  stopField.append(stopInput);

  const targetField = el("label", "dm-field");
  targetField.append(el("span", null, "Target window (hours)"));
  const targetInput = el("input", "clay-input");
  targetInput.type = "number";
  targetInput.min = "0";
  targetInput.max = "168";
  targetInput.step = "0.5";
  targetInput.value = "4";
  targetInput.name = "target_hours";
  targetField.append(targetInput);

  const submit = el("button", "clay-btn", "Start meter");
  submit.type = "submit";
  form.append(idField, stopField, targetField, submit);

  const error = el("p", "dm-error");
  error.setAttribute("role", "alert");

  const hero = el("div", "dm-hero");
  const heroLabel = el("p", "dm-label", "Cost so far");
  const heroValue = el("p", "dm-counter", "₹0");
  heroValue.setAttribute("aria-live", "off");
  hero.append(heroLabel, heroValue);

  const grid = el("dl", "dm-grid");
  const stats = {};
  for (const [key, label] of [
    ["perMinute", "Cost per minute"],
    ["projected", "Projected to restock"],
    ["target", "If part arrives in target"],
    ["saving", "Saving vs projected"],
  ]) {
    const tile = el("div", "clay-tile dm-tile");
    const dt = el("dt", null, label);
    const dd = el("dd", "dm-stat", "—");
    tile.append(dt, dd);
    grid.append(tile);
    stats[key] = dd;
  }

  const barWrap = el("div", "dm-bar");
  barWrap.setAttribute("role", "progressbar");
  barWrap.setAttribute("aria-valuemin", "0");
  barWrap.setAttribute("aria-valuemax", "100");
  barWrap.setAttribute("aria-label", "Elapsed time as a share of projected restock time");
  const barFill = el("div", "dm-bar-fill");
  barWrap.append(barFill);
  const barCaption = el("p", "dm-caption", "");

  card.append(head, form, error, hero, grid, barWrap, barCaption);
  root.append(card);

  return { card, form, idInput, stopInput, targetInput, live, error, heroValue, stats, barFill, barWrap, barCaption };
}

export function mountDowntimeMeter(root) {
  if (!(root instanceof HTMLElement)) throw new TypeError("mountDowntimeMeter(root): root must be an element");
  const ui = buildShell(root);
  ui.stopInput.value = toLocalInputValue(new Date(Date.now() - 2 * 3600 * 1000));

  let snapshot = null; // server response
  let anchorMs = 0;    // Date.now() when the snapshot was received
  let tickId = null;
  let syncId = null;
  let controller = null;
  let disposed = false;

  function setError(message) {
    ui.error.textContent = message || "";
    ui.error.hidden = !message;
  }

  function render() {
    if (!snapshot) return;
    const ageHours = (Date.now() - anchorMs) / 3600000;
    const elapsed = snapshot.running ? snapshot.elapsed_hours + ageHours : 0;
    const rate = snapshot.rate_per_hour_inr;
    const restock = snapshot.restock_hours;
    const target = snapshot.target_hours;
    const projectedHours = Math.max(elapsed, restock);
    const targetHours = Math.max(elapsed, target);
    const projected = projectedHours * rate;
    const targetCost = targetHours * rate;
    const saving = Math.max(0, projected - targetCost);

    ui.heroValue.textContent = inrPrecise.format(elapsed * rate);
    ui.stats.perMinute.textContent = `${inrPrecise.format(rate / 60)} / min`;
    ui.stats.projected.textContent = `${inr.format(projected)} in ${restock.toFixed(1)} h`;
    ui.stats.target.textContent = `${inr.format(targetCost)} in ${targetHours.toFixed(1)} h`;
    ui.stats.saving.textContent = inr.format(saving);

    const pct = projectedHours > 0 ? Math.min(100, (elapsed / projectedHours) * 100) : 0;
    ui.barFill.style.width = `${pct.toFixed(1)}%`;
    ui.barWrap.setAttribute("aria-valuenow", pct.toFixed(0));
    ui.barCaption.textContent = snapshot.running
      ? `${elapsed.toFixed(2)} h down. Restock expected at ${restock.toFixed(1)} h (${snapshot.restock_source === "history" ? "median of delivered requests" : "baseline estimate"}).`
      : "No stop time set. Pick when the line stopped to start the meter.";
    ui.live.textContent = snapshot.running ? "Running" : "Idle";
    ui.live.classList.toggle("is-running", snapshot.running);
  }

  async function load() {
    const factoryId = ui.idInput.value.trim();
    if (!factoryId) return setError("Enter a factory ID.");
    const params = new URLSearchParams();
    if (ui.stopInput.value) {
      const d = new Date(ui.stopInput.value);
      if (Number.isNaN(d.getTime())) return setError("Stop time is not a valid date.");
      params.set("stopped_at", d.toISOString());
    }
    const target = parseFloat(ui.targetInput.value);
    if (Number.isFinite(target)) params.set("target_hours", String(target));

    if (controller) controller.abort();
    controller = new AbortController();
    ui.form.querySelector("button[type=submit]").disabled = true;
    try {
      const url = `${ENDPOINT}/${encodeURIComponent(factoryId)}?${params.toString()}`;
      const res = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
      const body = await res.json().catch(() => ({}));
      if (disposed) return;
      if (!res.ok) {
        snapshot = null;
        ui.heroValue.textContent = "₹0";
        return setError((body.error && body.error.message) || `Request failed (${res.status}).`);
      }
      snapshot = body;
      anchorMs = Date.now();
      setError("");
      render();
    } catch (err) {
      if (err.name === "AbortError" || disposed) return;
      setError("Cannot reach the API right now. Try again in a moment.");
    } finally {
      ui.form.querySelector("button[type=submit]").disabled = false;
    }
  }

  const onSubmit = (event) => {
    event.preventDefault();
    load();
  };
  ui.form.addEventListener("submit", onSubmit);

  tickId = window.setInterval(render, TICK_MS);
  syncId = window.setInterval(load, SYNC_MS);
  load();

  return {
    refresh: load,
    unmount() {
      disposed = true;
      window.clearInterval(tickId);
      window.clearInterval(syncId);
      if (controller) controller.abort();
      ui.form.removeEventListener("submit", onSubmit);
      root.textContent = "";
      root.classList.remove("dm-root");
    },
  };
}

export default mountDowntimeMeter;
