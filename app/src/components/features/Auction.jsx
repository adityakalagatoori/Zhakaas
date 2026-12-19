// Fast Reverse Auction. POST /api/v1/features/auction/{request_id}/bids and /{request_id}/close
import { useState } from "react";
import { describeError, errorCode, featurePost } from "./featureApi.js";
import { Alert, EmptyState, Field } from "./common.jsx";

const WEIGHTS = { eta: 60, price: 25, reliability: 15 };

const BID_MESSAGES = {
  bid_window_closed: "The bid window has closed. Late bids are not accepted.",
  request_not_open: "This request is no longer taking bids.",
  supplier_out_of_range: "That supplier is outside the search radius.",
  supplier_excluded: "That supplier is excluded from this request.",
  supplier_not_found: "Unknown supplier id.",
  request_not_found: "Unknown request id.",
  invalid_bid: "Check the price and ETA values.",
};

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

export default function Auction() {
  const [requestId, setRequestId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [price, setPrice] = useState("");
  const [eta, setEta] = useState("");
  const [windowMinutes, setWindowMinutes] = useState("20");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ text: "", kind: "info" });
  const [bids, setBids] = useState([]);
  const [winner, setWinner] = useState(null);
  const [closed, setClosed] = useState(null); // result text after close

  async function onBid(e) {
    e.preventDefault();
    const id = requestId.trim();
    if (!id) {
      setStatus({ text: "Enter a request id first.", kind: "danger" });
      return;
    }
    const body = {
      supplier_id: supplierId.trim(),
      price_inr: Number(price),
      eta_hours: Number(eta),
    };
    const wm = Number(windowMinutes);
    if (Number.isInteger(wm) && wm >= 1) body.window_minutes = wm;
    setBusy(true);
    try {
      const data = await featurePost("auction", `/${encodeURIComponent(id)}/bids`, body);
      setStatus({ text: `Bid from ${data.bid.supplier_id} recorded at ${money(data.bid.price_inr)}.`, kind: "ok" });
      setPrice("");
      setEta("");
    } catch (err) {
      const code = errorCode(err);
      setStatus({ text: BID_MESSAGES[code] || describeError(err, "Bid failed."), kind: "danger" });
    } finally {
      setBusy(false);
    }
  }

  async function onClose() {
    const id = requestId.trim();
    if (!id) {
      setStatus({ text: "Enter a request id first.", kind: "danger" });
      return;
    }
    setBusy(true);
    try {
      const data = await featurePost("auction", `/${encodeURIComponent(id)}/close`);
      const list = Array.isArray(data.bids) ? data.bids : [];
      setBids(list);
      setWinner(data.winner || null);
      const awarded = data.status === "awarded";
      setClosed(
        awarded
          ? `Awarded to ${data.winner}. Request is ${data.request_status}.`
          : "No bids received. The request stays open.",
      );
      setStatus({
        text: awarded ? "Hold placed on the winning supplier." : "Nothing to award yet.",
        kind: awarded ? "ok" : "info",
      });
    } catch (err) {
      setStatus({
        text: errorCode(err) === "window_open"
          ? "The window is still open. Close it after the window ends."
          : describeError(err, "Close failed."),
        kind: "danger",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card feat-card auction-root" aria-labelledby="auction-title">
      <header className="feat-head">
        <div>
          <h2 id="auction-title">Fast Reverse Auction</h2>
          <p className="muted">Line down? Let nearby suppliers bid on price and ETA.</p>
        </div>
      </header>

      <form className="feat-form auction-form" onSubmit={onBid} noValidate>
        <Field label="Request" htmlFor="auction-request">
          <input id="auction-request" className="input" type="text" placeholder="R-…" autoComplete="off"
            value={requestId} onChange={(e) => setRequestId(e.target.value)} />
        </Field>
        <Field label="Supplier" htmlFor="auction-supplier">
          <input id="auction-supplier" className="input" type="text" placeholder="S-001" autoComplete="off"
            value={supplierId} onChange={(e) => setSupplierId(e.target.value)} />
        </Field>
        <Field label="Price (₹)" htmlFor="auction-price">
          <input id="auction-price" className="input" type="number" min="1" step="0.01" required
            value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field label="ETA (h)" htmlFor="auction-eta">
          <input id="auction-eta" className="input" type="number" min="0" step="0.1" required
            value={eta} onChange={(e) => setEta(e.target.value)} />
        </Field>
        <Field label="Window (min)" htmlFor="auction-window" hint="Used when the first bid opens the auction.">
          <input id="auction-window" className="input" type="number" min="1" max="120" step="1"
            value={windowMinutes} onChange={(e) => setWindowMinutes(e.target.value)} />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={busy}>Place bid</button>
      </form>

      <div className="auction-actions">
        <button className="btn" type="button" disabled={busy} onClick={onClose}>Close auction</button>
      </div>

      {status.text ? (
        status.kind === "danger" ? (
          <Alert kind="danger" role="alert">{status.text}</Alert>
        ) : (
          <p className={`feat-status auction-status is-${status.kind}`} role="status" aria-live="polite">{status.text}</p>
        )
      ) : null}

      <p className="small">
        {`Scoring: ETA ${WEIGHTS.eta}% · price ${WEIGHTS.price}% · reliability ${WEIGHTS.reliability}%. Ties go to the faster ETA, then the lower price, then the earlier bid.`}
      </p>

      {closed ? <p><strong>{closed}</strong></p> : null}

      {bids.length === 0 ? (
        <EmptyState title="No bids to show">
          No bids yet. Bids close when the window ends.
        </EmptyState>
      ) : (
        <ol className="auction-list" aria-label="Bids ranked by score">
          {bids.map((bid, index) => {
            const isWinner = Boolean(winner) && bid.supplier_id === winner;
            const width = Math.max(0, Math.min(1, Number(bid.score) || 0)) * 100;
            return (
              <li key={`${bid.supplier_id}-${index}`} className={`auction-bid${isWinner ? " is-winner" : ""}`}>
                <div className="auction-rank">{`#${bid.rank || index + 1}`}</div>
                <div className="auction-bid-main">
                  <strong>{bid.supplier_id || "supplier"}</strong>
                  <span className="auction-meta">
                    {`${money(bid.price_inr)} · ETA ${hours(bid.eta_hours)} · ${bid.distance_km ?? "—"} km`}
                  </span>
                  <div className="auction-bar" role="meter" aria-valuemin={0} aria-valuemax={100}
                    aria-valuenow={Math.round(width)} aria-label={`score ${Math.round(width)} of 100`}>
                    <span className="auction-bar-fill" style={{ width: `${width.toFixed(1)}%` }} />
                  </div>
                </div>
                <div className="auction-score">{bid.score == null ? "pending" : pct(bid.score)}</div>
                {isWinner ? <span className="auction-badge">Winner: hold placed</span> : <span />}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
