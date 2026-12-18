/*
 * SpareSetu feature: Fast Reverse Auction panel.
 * Usage: import { mountAuction } from "./features/auction.js"; mountAuction(document.querySelector("#auction"));
 * Talks to POST /api/v1/features/auction/{request_id}/bids and /close.
 * Built with DOM APIs and textContent only, so server text is never parsed as HTML.
 */

const BASE = "/api/v1/features/auction";
const WEIGHTS = { eta: 60, price: 25, reliability: 15 };

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—";
}

function hours(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(1)} h` : "—";
}

function pct(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${Math.round(n * 100)}%` : "—";
}

async function call(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }
  if (!res.ok) {
    const err = (data && data.error) || { code: `http_${res.status}`, message: res.statusText };
    const failure = new Error(err.message || "Request failed");
    failure.code = err.code;
    throw failure;
  }
  return data;
}

function scoreBar(score) {
  const width = Math.max(0, Math.min(1, Number(score) || 0)) * 100;
  return el("div", { class: "auction-bar", role: "meter", "aria-valuemin": "0", "aria-valuemax": "100",
    "aria-valuenow": String(Math.round(width)), "aria-label": `score ${Math.round(width)} of 100` }, [
    el("span", { class: "auction-bar-fill", style: `width:${width.toFixed(1)}%` }),
  ]);
}

function renderBids(list, bids, winner) {
  list.replaceChildren();
  if (!bids || bids.length === 0) {
    list.append(el("li", { class: "auction-empty", text: "No bids yet. Bids close when the window ends." }));
    return;
  }
  bids.forEach((bid, index) => {
    const isWinner = winner && bid.supplier_id === winner;
    list.append(el("li", { class: `auction-bid${isWinner ? " is-winner" : ""}` }, [
      el("div", { class: "auction-rank", text: `#${bid.rank || index + 1}` }),
      el("div", { class: "auction-bid-main" }, [
        el("strong", { text: bid.supplier_id || "supplier" }),
        el("span", { class: "auction-meta",
          text: `${money(bid.price_inr)} · ETA ${hours(bid.eta_hours)} · ${bid.distance_km ?? "—"} km` }),
        scoreBar(bid.score),
      ]),
      el("div", { class: "auction-score", text: bid.score == null ? "pending" : pct(bid.score) }),
      isWinner ? el("span", { class: "auction-badge", text: "Winner: hold placed" }) : el("span"),
    ]));
  });
}

export function mountAuction(root) {
  if (!root) throw new Error("mountAuction needs a root element");
  root.classList.add("auction-root");

  const status = el("p", { class: "auction-status", role: "status", "aria-live": "polite" });
  const bidsList = el("ol", { class: "auction-list", "aria-label": "Bids ranked by score" });
  const result = el("div", { class: "auction-result", hidden: "" });

  const requestInput = el("input", { id: "auction-request", type: "text", required: "", placeholder: "R-…",
    autocomplete: "off", "aria-label": "Request id" });
  const supplierInput = el("input", { id: "auction-supplier", type: "text", required: "", placeholder: "S-001",
    autocomplete: "off", "aria-label": "Supplier id" });
  const priceInput = el("input", { id: "auction-price", type: "number", min: "1", step: "0.01", required: "",
    "aria-label": "Price in rupees" });
  const etaInput = el("input", { id: "auction-eta", type: "number", min: "0", step: "0.1", required: "",
    "aria-label": "ETA in hours" });
  const windowInput = el("input", { id: "auction-window", type: "number", min: "1", max: "120", step: "1",
    value: "20", "aria-label": "Window in minutes (used when the first bid opens the auction)" });

  const bidForm = el("form", { class: "auction-form", novalidate: "" }, [
    el("div", { class: "auction-fields" }, [
      el("label", {}, [el("span", { text: "Request" }), requestInput]),
      el("label", {}, [el("span", { text: "Supplier" }), supplierInput]),
      el("label", {}, [el("span", { text: "Price (₹)" }), priceInput]),
      el("label", {}, [el("span", { text: "ETA (h)" }), etaInput]),
      el("label", {}, [el("span", { text: "Window (min)" }), windowInput]),
    ]),
    el("button", { type: "submit", class: "auction-btn" , text: "Place bid" }),
  ]);

  const closeBtn = el("button", { type: "button", class: "auction-btn auction-btn-ghost", text: "Close auction" });

  const weightsNote = el("p", { class: "auction-note",
    text: `Scoring: ETA ${WEIGHTS.eta}% · price ${WEIGHTS.price}% · reliability ${WEIGHTS.reliability}%. ` +
      "Ties go to the faster ETA, then the lower price, then the earlier bid." });

  function setStatus(text, kind = "info") {
    status.textContent = text;
    status.dataset.kind = kind;
  }

  bidForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const requestId = requestInput.value.trim();
    if (!requestId) return setStatus("Enter a request id first.", "error");
    const body = {
      supplier_id: supplierInput.value.trim(),
      price_inr: Number(priceInput.value),
      eta_hours: Number(etaInput.value),
    };
    const windowMinutes = Number(windowInput.value);
    if (Number.isInteger(windowMinutes) && windowMinutes >= 1) body.window_minutes = windowMinutes;
    try {
      const data = await call(`/${encodeURIComponent(requestId)}/bids`, body);
      setStatus(`Bid from ${data.bid.supplier_id} recorded at ${money(data.bid.price_inr)}.`, "ok");
      priceInput.value = "";
      etaInput.value = "";
    } catch (err) {
      const messages = {
        bid_window_closed: "The bid window has closed. Late bids are not accepted.",
        request_not_open: "This request is no longer taking bids.",
        supplier_out_of_range: "That supplier is outside the search radius.",
        supplier_excluded: "That supplier is excluded from this request.",
        supplier_not_found: "Unknown supplier id.",
        request_not_found: "Unknown request id.",
        invalid_bid: "Check the price and ETA values.",
      };
      setStatus(messages[err.code] || err.message || "Bid failed.", "error");
    }
  });

  closeBtn.addEventListener("click", async () => {
    const requestId = requestInput.value.trim();
    if (!requestId) return setStatus("Enter a request id first.", "error");
    try {
      const data = await call(`/${encodeURIComponent(requestId)}/close`);
      renderBids(bidsList, data.bids, data.winner);
      result.hidden = false;
      result.replaceChildren(el("strong", {
        text: data.status === "awarded"
          ? `Awarded to ${data.winner}. Request is ${data.request_status}.`
          : "No bids received. The request stays open.",
      }));
      setStatus(data.status === "awarded" ? "Hold placed on the winning supplier." : "Nothing to award yet.",
        data.status === "awarded" ? "ok" : "info");
    } catch (err) {
      setStatus(err.code === "window_open"
        ? "The window is still open. Close it after the window ends."
        : err.message || "Close failed.", "error");
    }
  });

  root.replaceChildren(
    el("header", { class: "auction-head" }, [
      el("h3", { text: "Fast reverse auction" }),
      el("p", { class: "auction-sub", text: "Line down? Let nearby suppliers bid on price and ETA." }),
    ]),
    bidForm,
    el("div", { class: "auction-actions" }, [closeBtn]),
    status,
    weightsNote,
    bidsList,
    result,
  );
  renderBids(bidsList, [], null);
  return { destroy() { root.replaceChildren(); root.classList.remove("auction-root"); } };
}

export default mountAuction;
