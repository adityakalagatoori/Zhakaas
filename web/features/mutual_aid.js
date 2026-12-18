/*
 * SpareSetu Mutual-Aid Pool widget.
 *
 * Vanilla ES module. Usage:  import { mountMutualAid } from "./features/mutual_aid.js";
 *                            const unmount = mountMutualAid(document.getElementById("pool-root"));
 *
 * Talks to /api/v1/features/pool (override with window.SPARESETU_API_BASE). Every dynamic value
 * is written with textContent, never innerHTML. Errors from the API are shown as-is.
 */

const API_BASE = (window.SPARESETU_API_BASE || "/api/v1").replace(/\/+$/, "");
const POOL_BASE = `${API_BASE}/features/pool`;
const TIMEOUT_MS = 6000;
const MAX_QTY = 100000;
const ID_RE = /^[A-Za-z]{1,3}-[A-Za-z0-9_-]{1,64}$/;
const BORROW_RE = /^BR-[A-Za-z0-9_-]{1,64}$/;

export class PoolApiError extends Error {
  constructor(status, code, message, fields = {}) {
    super(message);
    this.name = "PoolApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

async function request(method, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${POOL_BASE}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const err = data.error || {};
      const detail = typeof data.detail === "string" ? data.detail : "";
      throw new PoolApiError(res.status, err.code || "HTTP_ERROR",
        err.message || detail || `request failed (${res.status})`, err.fields || {});
    }
    return data;
  } catch (e) {
    if (e instanceof PoolApiError) throw e;
    const offline = e.name === "AbortError" ? "request timed out" : "pool service unreachable";
    throw new PoolApiError(0, "OFFLINE", offline);
  } finally {
    clearTimeout(timer);
  }
}

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
};

function field(label, input, hint) {
  return el("label", { class: "ma-field" },
    el("span", { class: "ma-label" }, label),
    input,
    hint ? el("small", { class: "ma-hint" }, hint) : null);
}

function textInput(name, placeholder, pattern) {
  const attrs = { type: "text", name, placeholder, autocomplete: "off", maxlength: "80" };
  if (pattern) attrs.pattern = pattern;
  return el("input", attrs);
}

function qtyInput(name) {
  return el("input", { type: "number", name, min: "1", max: String(MAX_QTY), step: "1", value: "1" });
}

function readForm(form) {
  const data = {};
  for (const input of form.querySelectorAll("input")) data[input.name] = input.value.trim();
  return data;
}

function validId(value, label) {
  if (!ID_RE.test(value)) throw new Error(`${label} must look like F-001 or P-BRG-25`);
  return value;
}

function validOnHand(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new Error("Units you hold must be a whole number from 0 to 1000000");
  return n;
}

function validQty(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_QTY) throw new Error(`${label} must be a whole number from 1 to ${MAX_QTY}`);
  return n;
}

export function mountMutualAid(root) {
  if (!root) throw new Error("mountMutualAid needs a root element");
  const controller = new AbortController();
  const state = { cluster: "", lastBorrow: "" };

  const clusterInput = textInput("cluster_id", "Cluster, e.g. C-001", null);
  clusterInput.value = "C-001";
  const status = el("div", { class: "ma-status", role: "status", "aria-live": "polite" });
  const poolBody = el("tbody");
  const loansBody = el("tbody");
  const pledgesBody = el("tbody");
  const borrowIdOut = el("code", { class: "ma-code" }, "none yet");

  const setStatus = (msg, kind = "info") => {
    status.textContent = msg;
    status.dataset.kind = kind;
  };

  function fillRows(tbody, rows, emptyText, cols) {
    tbody.replaceChildren();
    if (!rows.length) {
      tbody.append(el("tr", {}, el("td", { colspan: String(cols), class: "ma-empty" }, emptyText)));
      return;
    }
    for (const cells of rows) {
      tbody.append(el("tr", {}, ...cells.map((c) => el("td", {}, c))));
    }
  }

  async function refresh() {
    const cluster = clusterInput.value.trim();
    if (!ID_RE.test(cluster)) {
      setStatus("Enter a valid cluster id, e.g. C-001.", "error");
      return;
    }
    state.cluster = cluster;
    try {
      const snap = await request("GET", `/${encodeURIComponent(cluster)}`);
      if (controller.signal.aborted) return;
      fillRows(poolBody,
        snap.parts.map((p) => [p.part_id, p.pledged_open, p.lent_out, p.available]),
        "No open pledges in this cluster yet.", 4);
      fillRows(pledgesBody,
        snap.pledges.map((p) => [p.id, p.factory_id, p.part_id, p.qty, p.lent_qty,
          p.open ? "open" : "expired"]),
        "No pledges yet.", 6);
      fillRows(loansBody,
        snap.active_loans.map((l) => [l.borrow_id, l.borrower_id, l.lender_id, l.part_id, l.qty]),
        "No active loans.", 5);
    } catch (e) {
      setStatus(e.message, "error");
    }
  }

  async function act(fn, okMsg) {
    try {
      const result = await fn();
      setStatus(okMsg(result), "ok");
      await refresh();
      return result;
    } catch (e) {
      const extra = e.fields && Object.keys(e.fields).length
        ? ` (${Object.entries(e.fields).map(([k, v]) => `${k}: ${v}`).join(", ")})`
        : "";
      setStatus(`${e.code ? e.code + ": " : ""}${e.message}${extra}`, "error");
      return null;
    }
  }

  const pledgeForm = el("form", { class: "ma-card-form", novalidate: "" });
  const pFactory = textInput("factory_id", "F-001");
  const pPart = textInput("part_id", "P-BRG-25");
  const pQty = qtyInput("qty");
  const pOnHand = el("input", { type: "number", name: "on_hand", min: "0", step: "1", value: "3" });
  pledgeForm.append(
    el("h3", {}, "Pledge spare stock"),
    field("Factory", pFactory),
    field("Part", pPart),
    field("Units to pledge", pQty, "Keep-one rule: you always keep at least one unit."),
    field("Units you hold now", pOnHand),
    el("button", { type: "submit", class: "ma-btn" }, "Pledge to pool"),
  );
  pledgeForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    act(async () => {
      const body = {
        factory_id: validId(pFactory.value.trim(), "Factory"),
        part_id: validId(pPart.value.trim(), "Part"),
        qty: validQty(pQty.value, "Units to pledge"),
        on_hand: validOnHand(pOnHand.value),
      };
      return request("POST", "/pledge", body);
    }, (doc) => `Pledged ${doc.qty} unit(s) of ${doc.part_id} from ${doc.factory_id}.`);
  });

  const borrowForm = el("form", { class: "ma-card-form", novalidate: "" });
  const bFactory = textInput("factory_id", "F-002");
  const bPart = textInput("part_id", "P-BRG-25");
  const bQty = qtyInput("qty");
  borrowForm.append(
    el("h3", {}, "Borrow from the pool"),
    field("Borrowing factory", bFactory),
    field("Part", bPart),
    field("Units needed", bQty, "Capped at units you pledged in the last 30 days, minus loans out."),
    el("button", { type: "submit", class: "ma-btn" }, "Borrow"),
  );
  borrowForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    act(async () => {
      const body = {
        factory_id: validId(bFactory.value.trim(), "Borrowing factory"),
        part_id: validId(bPart.value.trim(), "Part"),
        qty: validQty(bQty.value, "Units needed"),
      };
      const res = await request("POST", "/borrow", body);
      state.lastBorrow = res.borrow_id;
      borrowIdOut.textContent = res.borrow_id;
      return res;
    }, (res) => `Borrowed ${res.qty} unit(s) as ${res.borrow_id} from ${res.loans.length} lender(s).`);
  });

  const returnForm = el("form", { class: "ma-card-form", novalidate: "" });
  const rFactory = textInput("factory_id", "F-002");
  const rBorrow = textInput("borrow_id", "BR-...");
  returnForm.append(
    el("h3", {}, "Return a borrow"),
    field("Borrowing factory", rFactory),
    field("Borrow id", rBorrow, "Shown after a successful borrow."),
    el("button", { type: "submit", class: "ma-btn" }, "Return"),
  );
  returnForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    act(async () => {
      const borrowId = rBorrow.value.trim() || state.lastBorrow;
      if (!BORROW_RE.test(borrowId)) throw new Error("Borrow id must look like BR-abc123");
      return request("POST", "/return", {
        factory_id: validId(rFactory.value.trim(), "Borrowing factory"),
        borrow_id: borrowId,
      });
    }, (res) => `Returned ${res.returned_qty} unit(s) of ${res.borrow_id}; stock is back in the pool.`);
  });

  const refreshBtn = el("button", { type: "button", class: "ma-btn ma-btn--ghost" }, "Refresh pool");
  refreshBtn.addEventListener("click", () => refresh(), { signal: controller.signal });
  clusterInput.addEventListener("change", () => refresh(), { signal: controller.signal });

  const table = (head, body) => el("div", { class: "ma-table-wrap" },
    el("table", { class: "ma-table" },
      el("thead", {}, el("tr", {}, ...head.map((h) => el("th", { scope: "col" }, h)))),
      body));

  root.classList.add("ma-root");
  root.replaceChildren(
    el("section", { class: "ma-header" },
      el("div", {},
        el("p", { class: "ma-kicker" }, "Novel feature"),
        el("h2", {}, "Mutual-Aid Pool"),
        el("p", { class: "ma-lede" },
          "Factories in one cluster pledge spare parts they hold in excess. A factory in trouble borrows them for a while and returns them. Fair use: you can borrow only what you pledged in the last 30 days, and every lender keeps at least one unit.")),
      el("label", { class: "ma-field ma-cluster" },
        el("span", { class: "ma-label" }, "Cluster"),
        clusterInput,
        refreshBtn)),
    status,
    el("div", { class: "ma-grid" }, pledgeForm, borrowForm, returnForm),
    el("p", { class: "ma-last" }, "Last borrow id: ", borrowIdOut),
    el("h3", { class: "ma-subhead" }, "Availability by part"),
    table(["Part", "Pledged (open)", "Lent out", "Available"], poolBody),
    el("h3", { class: "ma-subhead" }, "Pledges"),
    table(["Pledge", "Lender", "Part", "Units", "Lent", "State"], pledgesBody),
    el("h3", { class: "ma-subhead" }, "Active loans"),
    table(["Borrow", "Borrower", "Lender", "Part", "Units"], loansBody),
  );

  refresh();

  return function unmount() {
    controller.abort();
    root.classList.remove("ma-root");
    root.replaceChildren();
  };
}

export default mountMutualAid;
