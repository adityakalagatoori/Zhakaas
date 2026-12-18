/*
 * Supplier Trust Score widget.
 *
 *   import { mountTrust } from "./features/trust.js";
 *   const handle = mountTrust(document.querySelector("#trust"), { supplierId: "S-001" });
 *   handle.load("S-002");   // reload for another supplier
 *   handle.destroy();       // remove the widget and listeners
 *
 * Fetches GET <apiBase>/features/trust/<supplier_id> (apiBase defaults to window.SPARESETU_API_BASE or /api/v1).
 * Renders a score ring (0-100), the confidence band, the three plain-language reasons and component bars.
 * All text is inserted with textContent, never innerHTML, so supplier data cannot inject markup.
 */

const DEFAULT_BASE = (window.SPARESETU_API_BASE || "/api/v1").replace(/\/+$/, "");
const COMPONENT_LABELS = {
  delivery: "Delivery record",
  stock: "Stock accuracy",
  acceptance: "Offer acceptance",
  verification: "Verification",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function svgRing(score) {
  const NS = "http://www.w3.org/2000/svg";
  const size = 132;
  const stroke = 12;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("class", "trust-ring-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Trust score ${score} out of 100`);

  const track = document.createElementNS(NS, "circle");
  track.setAttribute("cx", size / 2);
  track.setAttribute("cy", size / 2);
  track.setAttribute("r", radius);
  track.setAttribute("class", "trust-ring-track");
  track.setAttribute("stroke-width", stroke);

  const arc = document.createElementNS(NS, "circle");
  arc.setAttribute("cx", size / 2);
  arc.setAttribute("cy", size / 2);
  arc.setAttribute("r", radius);
  arc.setAttribute("class", "trust-ring-arc");
  arc.setAttribute("stroke-width", stroke);
  arc.setAttribute("stroke-dasharray", `${circumference}`);
  arc.setAttribute("stroke-dashoffset", `${circumference}`);
  arc.setAttribute("transform", `rotate(-90 ${size / 2} ${size / 2})`);

  svg.append(track, arc);
  // animate on the next frame so the transition runs
  requestAnimationFrame(() => {
    arc.setAttribute("stroke-dashoffset", `${circumference * (1 - score / 100)}`);
  });
  return svg;
}

function bandClass(level) {
  return ["low", "medium", "high"].includes(level) ? `trust-band-${level}` : "trust-band-low";
}

function render(container, data) {
  container.replaceChildren();
  const card = el("article", "trust-card");

  const head = el("div", "trust-head");
  const ringWrap = el("div", "trust-ring");
  ringWrap.append(svgRing(data.score));
  ringWrap.append(el("div", "trust-ring-score", data.score));
  head.append(ringWrap);

  const meta = el("div", "trust-meta");
  meta.append(el("h3", "trust-title", "Supplier trust"));
  meta.append(el("p", "trust-id", data.supplier_id));
  const band = el("p", `trust-band ${bandClass(data.band.level)}`);
  band.append(el("span", "trust-band-level", `${data.band.level} confidence`));
  band.append(el("span", "trust-band-range", ` range ${data.band.low} to ${data.band.high}`));
  band.append(el("span", "trust-band-samples", ` from ${data.band.samples} samples`));
  meta.append(band);
  head.append(meta);
  card.append(head);

  const reasons = el("ul", "trust-reasons");
  for (const reason of data.reasons) reasons.append(el("li", "trust-reason", reason));
  card.append(reasons);

  const bars = el("div", "trust-bars");
  for (const key of Object.keys(COMPONENT_LABELS)) {
    const value = Number(data.components[key] ?? 0);
    const row = el("div", "trust-bar-row");
    row.append(el("span", "trust-bar-label", COMPONENT_LABELS[key]));
    const track = el("span", "trust-bar-track");
    const fill = el("span", "trust-bar-fill");
    fill.style.width = `${Math.round(value * 100)}%`;
    track.append(fill);
    row.append(track);
    row.append(el("span", "trust-bar-value", `${Math.round(value * 100)}%`));
    bars.append(row);
  }
  card.append(bars);
  card.append(el("p", "trust-foot", `Scored from history with a neutral prior (${data.version}).`));
  container.append(card);
}

function renderMessage(container, text, kind = "info") {
  container.replaceChildren(el("p", `trust-message trust-message-${kind}`, text));
}

export function mountTrust(root, options = {}) {
  if (!root) throw new TypeError("mountTrust: root element is required");
  const base = (options.apiBase || DEFAULT_BASE).replace(/\/+$/, "");
  const fetchImpl = options.fetch || window.fetch.bind(window);
  let controller = null;
  let destroyed = false;

  root.classList.add("trust-root");
  const form = el("form", "trust-form");
  const input = el("input", "trust-input");
  input.type = "search";
  input.placeholder = "Supplier ID, e.g. S-001";
  input.setAttribute("aria-label", "Supplier ID");
  input.value = options.supplierId || "";
  const submit = el("button", "trust-submit", "Check trust");
  submit.type = "submit";
  form.append(input, submit);
  const body = el("div", "trust-body");
  root.replaceChildren(form, body);

  async function load(supplierId) {
    const id = String(supplierId || "").trim();
    if (!id) return renderMessage(body, "Enter a supplier ID to see its trust score.");
    if (controller) controller.abort();
    controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    input.value = id;
    renderMessage(body, "Scoring supplier...");
    try {
      const res = await fetchImpl(`${base}/features/trust/${encodeURIComponent(id)}`, {
        signal: controller ? controller.signal : undefined,
        headers: { Accept: "application/json" },
      });
      if (destroyed) return undefined;
      if (res.status === 404) return renderMessage(body, `No supplier found for "${id}".`, "warn");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      render(body, data);
      return data;
    } catch (err) {
      if (destroyed || (err && err.name === "AbortError")) return undefined;
      renderMessage(body, "Trust score is unavailable right now. Try again shortly.", "error");
      return undefined;
    }
  }

  const onSubmit = (event) => {
    event.preventDefault();
    load(input.value);
  };
  form.addEventListener("submit", onSubmit);

  if (options.supplierId) load(options.supplierId);
  else renderMessage(body, "Enter a supplier ID to see its trust score.");

  return {
    load,
    destroy() {
      destroyed = true;
      if (controller) controller.abort();
      form.removeEventListener("submit", onSubmit);
      root.replaceChildren();
      root.classList.remove("trust-root");
    },
  };
}

export default mountTrust;
