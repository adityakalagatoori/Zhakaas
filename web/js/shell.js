/*
 * App shell: active navigation state, route announcements (aria-live), offline banner, toasts.
 * Exposes window.SpareSetu.toast(message, {type, timeout}) and window.SpareSetu.navigate(route).
 * Page modules add window.SpareSetu.mount(route, root) / unmount(route) hooks; see router.js.
 */

import { ROUTES, navigate, start } from "./router.js";

const MAX_TOASTS = 4;

function byId(id) {
  return document.getElementById(id);
}

/* ---------- Toasts ---------- */

export function toast(message, { type = "info", timeout = 4500 } = {}) {
  const region = byId("toast-region");
  if (!region) return null;

  const el = document.createElement("div");
  el.className = `toast toast--${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");

  const text = document.createElement("span");
  text.className = "toast-message";
  text.textContent = message;

  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "Dismiss notification");
  close.textContent = "×";

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    el.classList.remove("is-visible");
    el.addEventListener("transitionend", () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 400); // fallback if no transition runs
  };
  close.addEventListener("click", dismiss);

  el.append(text, close);
  region.append(el);
  while (region.children.length > MAX_TOASTS) region.firstElementChild.remove();

  requestAnimationFrame(() => el.classList.add("is-visible"));
  if (timeout > 0) timer = setTimeout(dismiss, timeout);
  return el;
}

/* ---------- Active nav and route announcements ---------- */

function setActive(route) {
  document.querySelectorAll(".primary-nav a[data-route]").forEach((link) => {
    const on = link.dataset.route === route;
    link.classList.toggle("is-active", on);
    if (on) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

function announce(text) {
  const el = byId("route-status");
  if (!el) return;
  el.textContent = "";
  setTimeout(() => {
    el.textContent = text;
  }, 50); // clearing first makes screen readers announce repeated text
}

window.addEventListener("sparesetu:route-start", (e) => {
  setActive(e.detail.route);
  announce(`Loading ${e.detail.title}`);
});

window.addEventListener("sparesetu:route-change", (e) => {
  const { title, ok } = e.detail;
  announce(ok ? `${title} page` : `${title} page could not be loaded`);
});

/* ---------- Offline banner ---------- */

window.addEventListener("sparesetu:offline-change", (e) => {
  const offline = e.detail.offline;
  const banner = byId("offline-banner");
  if (banner) banner.hidden = !offline;
  toast(
    offline ? "Live data unavailable. Showing offline demo data." : "Back online. Live data restored.",
    { type: offline ? "warn" : "success" }
  );
});

/* ---------- Public namespace (page modules add mount/unmount to this object) ---------- */

window.SpareSetu = Object.assign(window.SpareSetu || {}, {
  toast,
  navigate,
  routes: ROUTES,
  announce,
});

start();
