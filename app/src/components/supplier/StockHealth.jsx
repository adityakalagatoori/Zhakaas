import { useCallback, useEffect, useState } from "react";
import { ApiError, del, get, isNetworkError, post } from "../../lib/api.js";
import { fmtDate, isStale } from "../../lib/portalFormat.js";
import { Alert } from "../Form.jsx";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "stale", label: "Stale" },
  { key: "unmatched", label: "Unmatched" },
];

/** Listings for one supplier from GET /stock?supplier_id=, with confirm and remove per row. */
export default function StockHealth({ hidden, supplierId, version, onCount }) {
  const [rows, setRows] = useState([]);
  const [state, setState] = useState("idle"); // idle | loading | ok | error
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("all");
  const [notice, setNotice] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);

  const reload = useCallback(() => setReloadTick((t) => t + 1), []);

  useEffect(() => {
    if (hidden || !supplierId) return undefined;
    let cancelled = false;
    setState("loading");
    setError(null);
    get("/stock", { query: { supplier_id: supplierId } })
      .then((body) => {
        if (cancelled) return;
        setRows(Array.isArray(body?.items) ? body.items : Array.isArray(body?.stock) ? body.stock : []);
        setState("ok");
      })
      .catch((err) => {
        if (cancelled) return;
        setRows([]);
        setState("error");
        setError(err?.message || "Could not load your listings. [सूची लोड नहीं हुई]");
      });
    return () => { cancelled = true; };
  }, [hidden, supplierId, version, reloadTick]);

  useEffect(() => {
    if (state !== "ok") return;
    const problems = rows.filter((s) => isStale(s) || !s.part_id).length;
    onCount?.(problems);
  }, [rows, state, onCount]);

  async function confirmRow(item) {
    setBusyId(item.id);
    setNotice(null);
    try {
      await post(`/stock/${encodeURIComponent(item.id)}/confirm`, { actor: supplierId, supplier_id: supplierId });
      setNotice({ tone: "success", text: "Thanks. The listing is confirmed and no longer stale. [धन्यवाद — सूची पुष्टि हुई]" });
      reload();
    } catch (err) {
      setNotice(describe(err, reload));
    } finally {
      setBusyId(null);
    }
  }

  async function removeRow(item) {
    if (!window.confirm("Remove this listing from SpareSetu?")) return;
    setBusyId(item.id);
    setNotice(null);
    try {
      await del(`/stock/${encodeURIComponent(item.id)}`, { query: { supplier_id: supplierId } });
      setNotice({ tone: "success", text: "Listing removed. [सूची हटाई गई]" });
      reload();
    } catch (err) {
      setNotice(describe(err, reload));
    } finally {
      setBusyId(null);
    }
  }

  if (hidden) return <section id="screen-health" hidden aria-labelledby="tab-health" />;

  const visible = rows.filter((s) => {
    if (filter === "stale") return isStale(s);
    if (filter === "unmatched") return !s.part_id;
    return true;
  });

  return (
    <section id="screen-health" aria-labelledby="tab-health">
      <div className="section-head">
        <h2>Your listings</h2>
        <button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={state === "loading"}>Refresh</button>
      </div>
      <p className="muted">Stale means not confirmed in 7 days or already past expiry. Unmatched means the part is not yet linked to the catalogue.</p>

      <ul className="filters" role="group" aria-label="Filter listings">
        {FILTERS.map((f) => (
          <li key={f.key}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
            </button>
          </li>
        ))}
      </ul>

      <Alert tone={notice?.tone} role="status">{notice?.text}</Alert>
      <Alert tone="danger" role="alert">{state === "error" ? error : null}</Alert>
      {state === "loading" ? <div className="skeleton skeleton-card" aria-hidden="true" /> : null}

      {state === "ok" && rows.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-text">No listings yet. Add stock to start. [अभी कोई सूची नहीं — स्टॉक जोड़ें]</p>
        </div>
      ) : null}
      {state === "ok" && rows.length > 0 && visible.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state-text">No listings match this filter. [इस फ़िल्टर से कोई सूची नहीं मिली]</p>
        </div>
      ) : null}

      {visible.length > 0 ? (
        <div className="table-wrap">
          <table className="table" id="health-table">
            <caption className="sr-only">Stock listings with health status</caption>
            <thead>
              <tr>
                <th scope="col">Part</th>
                <th scope="col">Qty</th>
                <th scope="col">Expires</th>
                <th scope="col">Last confirmed</th>
                <th scope="col">Status</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const stale = isStale(item);
                const unmatched = !item.part_id;
                return (
                  <tr key={item.id} data-stock-id={item.id} data-stale={stale ? "1" : "0"} data-unmatched={unmatched ? "1" : "0"}>
                    <td>
                      <div>{item.raw_name}</div>
                      <small className="muted">{item.part_number_raw || ""}</small>
                    </td>
                    <td>{item.qty ?? item.qty_raw ?? "Unknown"}</td>
                    <td>{fmtDate(item.expires_at)}</td>
                    <td>{fmtDate(item.observed_at)}</td>
                    <td>
                      <div className="inline-badges">
                        {stale ? <span className="sp-badge sp-badge-warn">Stale</span> : null}
                        {unmatched ? <span className="sp-badge sp-badge-muted">Unmatched</span> : null}
                        {!stale && !unmatched ? <span className="sp-badge sp-badge-ok">Healthy</span> : null}
                      </div>
                    </td>
                    <td>
                      <div className="request-actions">
                        <button type="button" className="btn btn-primary btn-sm" disabled={busyId === item.id} onClick={() => confirmRow(item)}>
                          Still in stock
                        </button>
                        <button type="button" className="btn btn-danger btn-sm" disabled={busyId === item.id} onClick={() => removeRow(item)}>
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function describe(err, reload) {
  if (err instanceof ApiError && err.status === 409) {
    reload();
    return { tone: "warning", text: `This listing changed elsewhere (${err.message}). It has been reloaded. [सूची बदल चुकी है — ताज़ा की गई]` };
  }
  if (isNetworkError(err)) return { tone: "danger", text: "Cannot reach SpareSetu right now. Try again when it is back. [कनेक्शन नहीं]" };
  if (err instanceof ApiError && err.status === 404) {
    reload();
    return { tone: "danger", text: "Not found. It may have been removed. [नहीं मिला — शायद हटाई जा चुकी है]" };
  }
  return { tone: "danger", text: err?.message || "Something went wrong. Try again. [कुछ गड़बड़ हुई]" };
}
