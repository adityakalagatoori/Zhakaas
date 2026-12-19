import { useEffect, useState } from "react";
import { get } from "../../lib/api.js";
import { STATUS_LABEL, URGENCY_LABEL } from "../../lib/labels.js";
import { asArray, fmtTime, timeOf } from "../../lib/portalFormat.js";
import { Alert, Badge, Field } from "../Form.jsx";

/** Requests raised by this factory, from GET /requests?factory_id=. Nothing is shown when the call fails. */
export default function RequestHistory({ hidden, factoryId, refreshKey, onTrack }) {
  const [rows, setRows] = useState([]);
  const [state, setState] = useState("idle"); // idle | loading | ok | error
  const [error, setError] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [order, setOrder] = useState("newest");

  useEffect(() => {
    if (hidden) return undefined;
    if (!factoryId) {
      setRows([]);
      setState("idle");
      setError(null);
      return undefined;
    }
    let cancelled = false;
    setState("loading");
    setError(null);
    get("/requests", { query: { factory_id: factoryId } })
      .then((body) => {
        if (cancelled) return;
        setRows(asArray(body, ["requests", "items"]));
        setState("ok");
      })
      .catch((err) => {
        if (cancelled) return;
        setRows([]);
        setState("error");
        setError(err?.message || "Could not load requests. [अनुरोध लोड नहीं हुए]");
      });
    return () => { cancelled = true; };
  }, [hidden, factoryId, refreshKey]);

  const shown = rows
    .filter((r) => r && (statusFilter === "all" || r.status === statusFilter))
    .sort((a, b) => {
      const d = timeOf(a.created_at) - timeOf(b.created_at);
      return order === "oldest" ? d : -d;
    });

  let emptyText = null;
  if (!factoryId) emptyText = "Pick your factory to see its requests. [पहले अपनी फैक्ट्री चुनें]";
  else if (state === "ok" && rows.length === 0) emptyText = "No requests yet. Raise one from New request. [अभी कोई अनुरोध नहीं है]";
  else if (state === "ok" && shown.length === 0) emptyText = "No requests match this status. [इस स्थिति का कोई अनुरोध नहीं]";

  return (
    <section id="panel-history" className="card" aria-labelledby="history-title" hidden={hidden}>
      <h2 id="history-title">Request history <span lang="hi">[अनुरोधों का इतिहास]</span></h2>

      <div className="history-controls">
        <Field id="status-filter" label={<>Status <span lang="hi">[स्थिति]</span></>}>
          <select id="status-filter" className="select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All [सभी]</option>
            {Object.entries(STATUS_LABEL).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </Field>
        <Field id="sort-order" label="Sort by time [समय के अनुसार]">
          <select id="sort-order" className="select" value={order} onChange={(e) => setOrder(e.target.value)}>
            <option value="newest">Newest first [नया पहले]</option>
            <option value="oldest">Oldest first [पुराना पहले]</option>
          </select>
        </Field>
      </div>

      <Alert tone="danger" role="alert">{state === "error" ? error : null}</Alert>
      {state === "loading" ? <div className="skeleton skeleton-card" aria-hidden="true" /> : null}

      {emptyText ? (
        <div className="empty-state">
          <p className="empty-state-text">{emptyText}</p>
          {factoryId && rows.length > 0 ? (
            <button type="button" className="btn" onClick={() => setStatusFilter("all")}>
              Clear filter [फ़िल्टर हटाएं]
            </button>
          ) : null}
        </div>
      ) : null}

      {shown.length > 0 ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Request [अनुरोध]</th>
                <th scope="col">Part [पार्ट]</th>
                <th scope="col">Qty [मात्रा]</th>
                <th scope="col">Urgency [तात्कालिकता]</th>
                <th scope="col">Status [स्थिति]</th>
                <th scope="col">Created [बनाया]</th>
                <th scope="col">Updated [बदला]</th>
                <th scope="col">Action [कार्रवाई]</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{r.part_query || "—"}</td>
                  <td>{r.qty_needed ?? "—"}</td>
                  <td>{URGENCY_LABEL[r.urgency] || r.urgency || "—"}</td>
                  <td><Badge status={r.status} labels={STATUS_LABEL} /></td>
                  <td>{fmtTime(r.created_at)}</td>
                  <td>{fmtTime(r.updated_at)}</td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Track request ${r.id} [अनुरोध ${r.id} देखें]`}
                      onClick={() => onTrack(r.id)}
                    >
                      Track [देखें]
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
