/*
 * SpareSetu hash router.
 *
 * Routes: #/home (default), #/factory, #/supplier, #/ops, #/map. Unknown hashes go to #/home.
 *
 * For each route the router:
 *   1. fetches the fragment web/views/<route>.html and imports the page module from ROUTES[route].module
 *      (in parallel), after first importing any DEPENDENCIES[route] (e.g. charts.js before ops.js);
 *   2. puts the fragment into <main id="view">. Fragments contain no <script> tags: the module does the work;
 *   3. calls the module's export named MOUNT_EXPORTS[route] with the root element, e.g. mountFactory(root).
 *      If that returns (or resolves to) a function, it is kept and called when the user leaves the route;
 *   4. calls window.SpareSetu.mount(route, root) / unmount(route) if they are defined (extra hook).
 * Hooks that throw are logged and do not break navigation.
 *
 * Events dispatched on window:
 *   sparesetu:route-start   detail {route, title}        navigation began
 *   sparesetu:route-change  detail {route, title, ok}    fragment is in place (ok=false if it failed to load)
 */

import { SpareSetuAPI } from "./api.js";
import { mountPageFx } from "./fx.js";

// Keep this shape: tests/web/test_frontend_static.py parses it (title, fragment, module, in that order).
export const ROUTES = {
  home: { title: "Home", fragment: "views/home.html", module: null },
  factory: { title: "Factory", fragment: "views/factory.html", module: "./factory.js" },
  supplier: { title: "Supplier", fragment: "views/supplier.html", module: "./supplier.js" },
  ops: { title: "Ops", fragment: "views/ops.html", module: "./ops.js" },
  map: { title: "Map", fragment: "views/map.html", module: "./map.js" },
};

// Export of each page module that mounts its view into the root element.
export const MOUNT_EXPORTS = {
  factory: "mountFactory",
  supplier: "mountSupplier",
  ops: "mountOps",
  map: "mountMap",
};

// Modules that must be imported before a route's page module runs (ops.js reads window.SpareSetuCharts).
export const DEPENDENCIES = {
  ops: ["./charts.js"],
};

export const DEFAULT_ROUTE = "home";

let token = 0;
let current = null;
// route -> teardown function returned by the page's mount export (called when leaving the route)
const teardowns = new Map();

export function parseHash(hash = window.location.hash) {
  const raw = (hash || "")
    .replace(/^#/, "")
    .replace(/^\/+/, "")
    .split("?")[0]
    .split("/")[0]
    .trim()
    .toLowerCase();
  return Object.prototype.hasOwnProperty.call(ROUTES, raw) ? raw : null;
}

export function navigate(route) {
  if (!Object.prototype.hasOwnProperty.call(ROUTES, route)) {
    throw new Error(`Unknown route: ${route}`);
  }
  window.location.hash = `/${route}`;
}

export function currentRoute() {
  return current;
}

function safeCall(fn, label) {
  try {
    return fn();
  } catch (err) {
    console.error(`SpareSetu ${label} failed:`, err);
    return undefined;
  }
}

async function loadFragment(path) {
  try {
    return { ok: true, html: await SpareSetuAPI.getText(path) };
  } catch (err) {
    console.warn(`SpareSetu could not load ${path}:`, err.message);
    return { ok: false };
  }
}

async function loadPage(route) {
  const spec = ROUTES[route].module;
  if (!spec) return null;
  try {
    for (const dep of DEPENDENCIES[route] || []) await import(dep);
    return await import(spec);
  } catch (err) {
    console.error(`SpareSetu page module ${spec} failed to load:`, err);
    return null;
  }
}

// Runs the teardown returned by the previous route's mount and the optional window hook.
function leave(route) {
  const teardown = teardowns.get(route);
  teardowns.delete(route);
  if (teardown) safeCall(teardown, "unmount");
  if (window.SpareSetu && typeof window.SpareSetu.unmount === "function") {
    safeCall(() => window.SpareSetu.unmount(route), "unmount");
  }
}

function mountPage(route, page, root) {
  const exportName = MOUNT_EXPORTS[route];
  if (!page || !exportName) return;
  if (typeof page[exportName] !== "function") {
    console.error(`SpareSetu page module for "${route}" does not export ${exportName}()`);
    return;
  }
  const result = safeCall(() => page[exportName](root), `mount ${route}`);
  Promise.resolve(result)
    .then((teardown) => {
      if (typeof teardown !== "function") return;
      if (current === route) teardowns.set(route, teardown);
      else safeCall(teardown, "unmount"); // navigated away while mounting
    })
    .catch((err) => console.error(`SpareSetu mount ${route} failed:`, err));
}

function unavailableMarkup(title) {
  return `<section class="route-error" role="alert">
    <h1>${title} is not available yet</h1>
    <p>This page could not be loaded. <a href="#/${DEFAULT_ROUTE}">Go to Home</a> or try again in a moment.</p>
  </section>`;
}

async function render(route, { focus }) {
  const mine = ++token;
  const meta = ROUTES[route];
  const root = document.getElementById("view");
  if (!root) return;

  if (current) leave(current);
  current = null;

  window.dispatchEvent(new CustomEvent("sparesetu:route-start", { detail: { route, title: meta.title } }));
  document.title = `${meta.title} · SpareSetu`;
  root.setAttribute("aria-busy", "true");
  root.innerHTML = `<p class="route-loading">Loading ${meta.title}…</p>`;

  const [fragment, page] = await Promise.all([loadFragment(meta.fragment), loadPage(route)]);
  if (mine !== token) return; // a newer navigation has started; drop this one

  root.innerHTML = fragment.ok ? fragment.html : unavailableMarkup(meta.title);
  root.setAttribute("aria-busy", "false");
  current = route;

  if (fragment.ok) {
    mountPage(route, page, root);
    mountPageFx(root, { route });
    if (window.SpareSetu && typeof window.SpareSetu.mount === "function") {
      safeCall(() => window.SpareSetu.mount(route, root), "mount");
    }
  }

  window.dispatchEvent(
    new CustomEvent("sparesetu:route-change", { detail: { route, title: meta.title, ok: fragment.ok } })
  );

  window.scrollTo({ top: 0, behavior: "auto" });
  if (focus) root.focus({ preventScroll: true });
}

function onHashChange() {
  let route = parseHash();
  if (!route) {
    window.history.replaceState(null, "", `#/${DEFAULT_ROUTE}`);
    route = DEFAULT_ROUTE;
  }
  render(route, { focus: true });
}

export function start() {
  window.addEventListener("hashchange", onHashChange);
  let route = parseHash();
  if (!route) {
    window.history.replaceState(null, "", `#/${DEFAULT_ROUTE}`);
    route = DEFAULT_ROUTE;
  }
  render(route, { focus: false });
}
