import { useMemo, useState } from "react";
import { fmtDateTime, fmtHours } from "../../lib/format.js";
import { TABLE_PAGE, requestsToCsv, tableRows } from "../../lib/opsModel.js";

const COLUMNS = [
  { key: "id", label: "Request" },
  { key: "factory", label: "Factory" },
  { key: "cluster", label: "Cluster" },
  { key: "part", label: "Part requested" },
  { key: "category", label: "Category" },
  { key: "urgency", label: "Urgency" },
  { key: "status", label: "Status" },
  { key: "created", label: "Created (UTC)" },
  { key: "hours", label: "Hours to deliver" },
];

const URGENCY_TONE = { line_down: "bad", critical: "warn" };

export default function RequestsTable({ view }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState({ key: "created", dir: -1 });
  const [message, setMessage] = useState("");

  const rows = useMemo(() => tableRows(view, { query, status, sort }), [view, query, status, sort]);
  const shown = rows.slice(0, TABLE_PAGE);

  const toggleSort = (key) => {
    setMessage("");
    setSort((s) =>
      s.key === key ? { key, dir: -s.dir } : { key, dir: key === "created" || key === "hours" ? -1 : 1 }
    );
  };

  const exportCsv = () => {
    const blob = new Blob([requestsToCsv(rows, view.labels)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sparesetu-requests-${view.days}d-${view.today}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage(`Exported ${rows.length} rows to CSV.`);
  };

  return (
    <section className="ops-panel ops-table-panel" aria-labelledby="ops-h-table">
      <div className="ops-table-bar">
        <h2 id="ops-h-table">Requests</h2>
        <div className="ops-filters">
          <label className="ops-sr" htmlFor="ops-f-search">
            Search requests
          </label>
          <input
            id="ops-f-search"
            className="ops-field"
            type="search"
            placeholder="Search id, factory, part…"
            autoComplete="off"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setMessage("");
            }}
          />
          <label className="ops-sr" htmlFor="ops-f-status">
            Filter by status
          </label>
          <select id="ops-f-status" className="ops-field" value={status} onChange={(e) => {
              setStatus(e.target.value);
              setMessage("");
            }}>
            <option value="all">All statuses</option>
            {view.statuses.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-primary btn-sm" onClick={exportCsv} disabled={!rows.length}>
            Export CSV
          </button>
        </div>
      </div>
      <div className="ops-table-wrap">
        <table className="ops-table" aria-describedby="ops-table-count">
          <thead>
            <tr>
              {COLUMNS.map((c) => {
                const active = sort.key === c.key;
                const aria = active ? (sort.dir > 0 ? "ascending" : "descending") : "none";
                return (
                  <th key={c.key} scope="col" aria-sort={aria}>
                    <button type="button" className="ops-th-btn" onClick={() => toggleSort(c.key)}>
                      {c.label}
                      <span aria-hidden="true">{active ? (sort.dir > 0 ? " ▲" : " ▼") : ""}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.length ? (
              shown.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{view.labels.factory(r.factoryId)}</td>
                  <td>{view.labels.cluster(r.clusterId)}</td>
                  <td>{r.partQuery}</td>
                  <td>{r.category}</td>
                  <td>
                    <span className={`ops-pill tone-${URGENCY_TONE[r.urgency] || "muted"}`}>{r.urgency}</span>
                  </td>
                  <td>{r.status}</td>
                  <td className="num">{fmtDateTime(r.created)}</td>
                  <td className="num">
                    {r.deliveredAt != null ? fmtHours((r.deliveredAt - r.created) / 36e5) : "–"}
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={COLUMNS.length} className="ops-empty-cell">
                  No requests match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p id="ops-table-count" className="ops-table-count" role="status">
        {message ||
          `Showing ${shown.length} of ${rows.length} matching requests (CSV exports all ${rows.length}).`}
      </p>
    </section>
  );
}
