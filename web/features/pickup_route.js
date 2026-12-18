/*
 * SpareSetu feature: Consolidated Pickup Planner (front end).
 *
 *   mountPickupRoute(root)   builds the planner inside `root` and returns {destroy()}.
 *   projectRoute(factory, stops, width, height)   pure helper: lat/lng -> SVG points.
 *   buildRouteSvg(route, width, height)           pure helper: plan response -> SVG element.
 *
 * The form posts to POST /api/v1/features/route/plan through SpareSetuAPI.post.
 * The route is drawn as one SVG polyline: factory -> stops in visit order -> factory.
 * All user-supplied text is written with textContent, never innerHTML.
 */

import { SpareSetuAPI, ApiError } from "../js/api.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PLAN_PATH = "/features/route/plan";
const KINDS = ["dealer", "factory", "repair_shop"];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Project factory + stops onto an SVG canvas. Longitude is scaled by cos(latitude) so
 * the map is not stretched. Returns {points: [{x, y, label}], factory: {x, y}} with the
 * factory first. Empty input returns the factory at the canvas centre.
 */
export function projectRoute(factory, stops, width = 600, height = 380, pad = 36) {
  const all = [factory, ...stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
  const lat0 = (factory.lat * Math.PI) / 180;
  const kx = Math.cos(lat0);
  const lats = all.map((p) => p.lat);
  const lngs = all.map((p) => p.lng * kx);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 1e-6;
  const spanLng = maxLng - minLng || 1e-6;
  const scale = Math.min((width - 2 * pad) / spanLng, (height - 2 * pad) / spanLat);
  const offX = (width - spanLng * scale) / 2;
  const offY = (height - spanLat * scale) / 2;
  const toXY = (p) => ({
    x: round1(offX + (p.lng * kx - minLng) * scale),
    y: round1(offY + (maxLat - p.lat) * scale),
  });
  const f = toXY(factory);
  return {
    factory: f,
    points: stops.map((s) => ({ ...toXY(s), label: String(s.supplier_id ?? "") })),
  };
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

/** Build the SVG polyline for a plan response (uses the order the server returned). */
export function buildRouteSvg(route, width = 600, height = 380) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "pr-svg");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Pickup route, ${route.order.length} stops, ${route.total_km} km`);

  const byId = new Map(route.stops.map((s) => [s.supplier_id, s]));
  const ordered = route.order.map((id) => byId.get(id)).filter(Boolean);
  const proj = projectRoute(route.factory, ordered, width, height);

  const grid = document.createElementNS(SVG_NS, "rect");
  grid.setAttribute("x", "0"); grid.setAttribute("y", "0");
  grid.setAttribute("width", String(width)); grid.setAttribute("height", String(height));
  grid.setAttribute("class", "pr-canvas");
  svg.appendChild(grid);

  const trail = [proj.factory, ...proj.points, proj.factory];
  const line = document.createElementNS(SVG_NS, "polyline");
  line.setAttribute("class", "pr-line");
  line.setAttribute("points", trail.map((p) => `${p.x},${p.y}`).join(" "));
  svg.appendChild(line);

  proj.points.forEach((p, i) => {
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", String(p.x));
    dot.setAttribute("cy", String(p.y));
    dot.setAttribute("r", "7");
    dot.setAttribute("class", "pr-stop");
    svg.appendChild(dot);

    const text = document.createElementNS(SVG_NS, "text");
    text.setAttribute("x", String(p.x + 10));
    text.setAttribute("y", String(p.y - 8));
    text.setAttribute("class", "pr-label");
    text.textContent = `${i + 1}. ${p.label}`;
    svg.appendChild(text);
  });

  const home = document.createElementNS(SVG_NS, "rect");
  home.setAttribute("x", String(proj.factory.x - 8));
  home.setAttribute("y", String(proj.factory.y - 8));
  home.setAttribute("width", "16");
  home.setAttribute("height", "16");
  home.setAttribute("class", "pr-factory");
  svg.appendChild(home);
  return svg;
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function numberOrNull(value) {
  if (value === "" || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stopRow(stop, index) {
  const row = el("div", { class: "pr-row", "data-index": index });
  const id = el("input", { type: "text", maxlength: "64", placeholder: "Supplier ID", value: stop.supplier_id ?? "", "data-f": "supplier_id", "aria-label": "Supplier ID" });
  const lat = el("input", { type: "number", step: "0.00001", placeholder: "Lat", value: stop.lat ?? "", "data-f": "lat", "aria-label": "Latitude" });
  const lng = el("input", { type: "number", step: "0.00001", placeholder: "Lng", value: stop.lng ?? "", "data-f": "lng", "aria-label": "Longitude" });
  const kind = el("select", { "data-f": "kind", "aria-label": "Supplier kind" },
    KINDS.map((k) => el("option", { value: k, ...(k === (stop.kind ?? "dealer") ? { selected: "selected" } : {}) }, [k.replace("_", " ")])));
  const disp = el("input", { type: "number", min: "0", max: "72", step: "0.5", placeholder: "Pickup h", value: stop.dispatch_hours ?? 0, "data-f": "dispatch_hours", "aria-label": "Dispatch hours" });
  const remove = el("button", { type: "button", class: "pr-remove", "data-act": "remove", "aria-label": "Remove stop" }, ["Remove"]);
  row.append(id, lat, lng, kind, disp, remove);
  return row;
}

function readStops(list) {
  return [...list.querySelectorAll(".pr-row")].map((row) => {
    const get = (f) => row.querySelector(`[data-f="${f}"]`);
    return {
      supplier_id: get("supplier_id").value.trim(),
      lat: numberOrNull(get("lat").value),
      lng: numberOrNull(get("lng").value),
      kind: get("kind").value,
      dispatch_hours: numberOrNull(get("dispatch_hours").value) ?? 0,
    };
  });
}

function fmt(n, digits = 1) {
  return Number(n).toLocaleString("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function renderSummary(out, box) {
  box.replaceChildren();
  const tiles = [
    ["Total distance", `${fmt(out.total_km)} km`],
    ["Total time", `${fmt(out.total_minutes, 0)} min`],
    ["Saved vs separate trips", `${fmt(out.saving_km)} km (${fmt(out.saving_pct)}%)`],
    ["Time saved", `${fmt(out.saving_minutes, 0)} min`],
  ];
  for (const [label, value] of tiles) {
    box.append(el("div", { class: "pr-tile" }, [el("span", { class: "pr-tile-label" }, [label]), el("strong", { class: "pr-tile-value" }, [value])]));
  }
}

function renderLegs(out, box) {
  box.replaceChildren();
  if (!out.stops.length) {
    box.append(el("p", { class: "pr-empty" }, ["No stops yet. The factory is the only point, so there is nothing to route."]));
    return;
  }
  const rows = out.stops.map((s, i) =>
    el("tr", {}, [
      el("td", {}, [String(i + 1)]),
      el("td", {}, [s.supplier_id]),
      el("td", {}, [fmt(s.leg_km, 2)]),
      el("td", {}, [fmt(s.leg_minutes, 0)]),
      el("td", {}, [fmt(s.cumulative_km, 2)]),
    ]));
  rows.push(el("tr", { class: "pr-return" }, [
    el("td", {}, ["–"]), el("td", {}, ["Return to factory"]),
    el("td", {}, [fmt(out.return_leg_km, 2)]), el("td", {}, [fmt(out.return_leg_minutes, 0)]),
    el("td", {}, [fmt(out.total_km, 2)]),
  ]));
  box.append(el("table", { class: "pr-table" }, [
    el("thead", {}, [el("tr", {}, ["#", "Supplier", "Leg km", "Leg min", "Cum. km"].map((h) => el("th", {}, [h])))]),
    el("tbody", {}, rows),
  ]));
}

// ---------------------------------------------------------------------------
// Mount
// ---------------------------------------------------------------------------

export function mountPickupRoute(root) {
  if (!root) throw new Error("mountPickupRoute needs a root element");
  root.classList.add("pickup-route");

  const factoryLat = el("input", { type: "number", step: "0.00001", value: "18.76", "aria-label": "Factory latitude" });
  const factoryLng = el("input", { type: "number", step: "0.00001", value: "73.86", "aria-label": "Factory longitude" });
  const list = el("div", { class: "pr-list", role: "list" });
  const status = el("p", { class: "pr-status", role: "status", "aria-live": "polite" });
  const summary = el("div", { class: "pr-summary" });
  const canvas = el("div", { class: "pr-canvas-wrap" });
  const legs = el("div", { class: "pr-legs" });
  const planBtn = el("button", { type: "button", class: "pr-plan" }, ["Plan pickup route"]);
  const addBtn = el("button", { type: "button", class: "pr-add", "data-act": "add" }, ["+ Add supplier"]);

  list.append(stopRow({ supplier_id: "S-01", lat: 18.80, lng: 73.90 }, 0));
  list.append(stopRow({ supplier_id: "S-02", lat: 18.70, lng: 73.80, kind: "repair_shop", dispatch_hours: 1 }, 1));
  list.append(stopRow({ supplier_id: "S-03", lat: 18.77, lng: 73.87 }, 2));

  const form = el("form", { class: "pr-form", novalidate: "novalidate" }, [
    el("fieldset", { class: "pr-factory-fields" }, [
      el("legend", {}, ["Factory (start and return point)"]),
      el("label", {}, ["Lat ", factoryLat]),
      el("label", {}, ["Lng ", factoryLng]),
    ]),
    el("fieldset", { class: "pr-stops" }, [el("legend", {}, ["Suppliers to visit"]), list, addBtn]),
    planBtn,
  ]);

  root.replaceChildren(
    el("header", { class: "pr-head" }, [el("h2", {}, ["Consolidated pickup planner"]),
      el("p", {}, ["One trip, every supplier, back to the factory. Shortest time first."])]),
    form, status, summary, canvas, legs,
  );

  const onClick = (ev) => {
    const btn = ev.target.closest("button[data-act]");
    if (!btn) return;
    if (btn.dataset.act === "add") {
      const index = list.querySelectorAll(".pr-row").length;
      list.append(stopRow({ supplier_id: `S-${String(index + 1).padStart(2, "0")}` }, index));
    } else if (btn.dataset.act === "remove") {
      btn.closest(".pr-row").remove();
    }
  };

  const onSubmit = async (ev) => {
    ev.preventDefault();
    const body = {
      factory: { lat: numberOrNull(factoryLat.value), lng: numberOrNull(factoryLng.value) },
      stops: readStops(list),
    };
    planBtn.disabled = true;
    status.textContent = "Planning route…";
    try {
      const out = await SpareSetuAPI.post(PLAN_PATH, body);
      status.textContent = out.skipped.length
        ? `Planned. ${out.skipped.length} stop(s) skipped: ${out.skipped.map((s) => s.supplier_id || "(no id)").join(", ")}.`
        : "Planned.";
      renderSummary(out, summary);
      canvas.replaceChildren(buildRouteSvg(out));
      renderLegs(out, legs);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Could not plan the route. Check the coordinates and try again.";
      status.textContent = msg;
    } finally {
      planBtn.disabled = false;
    }
  };

  root.addEventListener("click", onClick);
  form.addEventListener("submit", onSubmit);

  return {
    destroy() {
      root.removeEventListener("click", onClick);
      form.removeEventListener("submit", onSubmit);
      root.replaceChildren();
      root.classList.remove("pickup-route");
    },
  };
}

export default mountPickupRoute;
