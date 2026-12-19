import { useCallback, useMemo, useState } from "react";
import { getList, getObject } from "../lib/payloads.js";
import { useLoad } from "../lib/useLoad.js";
import { buildOpsView } from "../lib/opsModel.js";
import { fmtNum } from "../lib/format.js";
import BarChart from "../components/charts/BarChart.jsx";
import DonutChart from "../components/charts/DonutChart.jsx";
import Funnel from "../components/charts/Funnel.jsx";
import Heatmap from "../components/charts/Heatmap.jsx";
import LineChart from "../components/charts/LineChart.jsx";
import KpiTiles from "../components/ops/KpiTiles.jsx";
import QualityList from "../components/ops/QualityList.jsx";
import RequestsTable from "../components/ops/RequestsTable.jsx";
import "../styles/ops.css";

const WINDOWS = [7, 30, 90];
const POLL_MS = 60000;
const PARTS_LIMIT = 200; // the API's maximum page for /parts; the synthetic catalogue has 200 parts.

// Every input comes from the live API. Any failure (including a timeout) rejects the whole load, so the
// page shows an error state rather than a partial dashboard built from guesses.
async function loadOpsInputs() {
  const [ops, quality, requests, clusters, factories, parts] = await Promise.all([
    getObject("/metrics/ops"),
    getObject("/metrics/quality"),
    getList("/requests", "requests"),
    getList("/clusters", "clusters"),
    getList("/factories", "factories"),
    getList("/parts", "parts", { limit: PARTS_LIMIT }),
  ]);
  return { ops, quality, requests, clusters, factories, parts };
}

function sourceText(phase, data) {
  if (!data && phase !== "error") return { text: "Loading from the API…", tone: "na" };
  if (phase === "error") return { text: "API unavailable", tone: "bad" };
  if (phase === "stale") return { text: "API unavailable · showing last loaded data", tone: "warn" };
  if (data && data.requests.length === 0) return { text: "Live API · no requests on record", tone: "warn" };
  return { text: "Live API · /api/v1", tone: "ok" };
}

export default function Ops() {
  const [days, setDays] = useState(30);
  const loader = useCallback(loadOpsInputs, []);
  const load = useLoad(loader, { pollMs: POLL_MS });
  const { phase, data, error, updatedAt, busy } = load;

  const view = useMemo(() => (data ? buildOpsView({ ...data, days }) : null), [data, days]);
  const source = sourceText(phase, data);
  const updatedLabel = updatedAt
    ? "Updated " + updatedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
    : "";

  return (
    <div className="ops" aria-busy={busy}>
      <header className="ops-head">
        <div>
          <h1>Operations console</h1>
          <p>
            Is the line moving? Requests raised, held, delivered, and where the process stalls. Every figure comes
            from the live API.
          </p>
        </div>
        <div className="ops-controls">
          <div className="ops-seg" role="group" aria-label="Time range">
            {WINDOWS.map((d) => (
              <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>
                {d} days
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={load.reload} disabled={busy}>
            {busy ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        <div className="ops-meta" role="status">
          <span className={`ops-pill tone-${source.tone}`}>{source.text}</span>
          {updatedLabel && <span>{updatedLabel}</span>}
          {view && (
            <span>
              Window: last {days} days to {view.today} (UTC)
            </span>
          )}
        </div>
      </header>

      {phase === "stale" && (
        <div className="ops-notice" role="alert">
          <p>
            The last refresh failed{error ? `: ${error.message}` : ""}. Figures below are from{" "}
            {updatedAt?.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}.
          </p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={load.reload} disabled={busy}>
            Retry
          </button>
        </div>
      )}

      {phase === "loading" && (
        <div className="ops-state" role="status">
          Loading live metrics from the API…
        </div>
      )}

      {phase === "error" && (
        <div className="ops-state ops-state-error" role="alert">
          <h2>The live API did not respond</h2>
          <p>
            The operations figures come only from the API, and no older copy is shown in its place.
            {error ? ` Reason: ${error.message}` : ""}
          </p>
          <button type="button" className="btn btn-primary" onClick={load.reload} disabled={busy}>
            {busy ? "Retrying…" : "Retry"}
          </button>
        </div>
      )}

      {view && (
        <>
          <section aria-labelledby="ops-h-kpi">
            <h2 id="ops-h-kpi" className="ops-sr">
              Key indicators
            </h2>
            <KpiTiles kpis={view.kpis} today={view.today} />
            <p className="ops-scope">
              Tiles use all-time totals from <code>/metrics/ops</code>, which has no date window. Charts, the funnel,
              stage times, categories and the table cover the last {days} days.
            </p>
          </section>

          <div className="ops-grid">
            <section className="ops-panel ops-span-2" aria-labelledby="ops-h-trend">
              <h2 id="ops-h-trend">Request flow</h2>
              <p className="ops-hint">Requests raised and delivered per day in the selected window.</p>
              <LineChart
                labels={view.trend.labels}
                series={[
                  { name: "Requests raised", values: view.trend.created, color: "#6d28d9" },
                  { name: "Delivered", values: view.trend.delivered, color: "#b45309" },
                ]}
                title="Requests raised and delivered per day"
                desc={`Daily requests raised and delivered over the last ${days} days, ending ${view.today}.`}
                emptyText="No requests in this window yet."
              />
            </section>

            <section className="ops-panel" aria-labelledby="ops-h-funnel">
              <h2 id="ops-h-funnel">Request funnel</h2>
              <p className="ops-hint">How far requests get, by stage.</p>
              <Funnel
                items={view.funnel}
                title="Request funnel by stage"
                desc="Requests that reached each stage in the window. Counts are cumulative."
                emptyText="No requests in this window yet."
              />
              <p className="ops-foot">
                Side paths in window: {fmtNum(view.sidePaths.noMatch)} no match,{" "}
                {fmtNum(view.sidePaths.cancelled)} cancelled.
              </p>
            </section>

            <section className="ops-panel" aria-labelledby="ops-h-stage">
              <h2 id="ops-h-stage">Time per stage</h2>
              <p className="ops-hint">Median hours requests sit in each stage. Long bars show where the line waits.</p>
              <BarChart
                items={view.stageTimes}
                title="Median hours per stage"
                desc="Median hours requests spend in each stage, from their status history."
                valueFormat={(v) => fmtNum(v, 1) + " h"}
                emptyText="Stage timings need status history, which this window does not have."
              />
            </section>

            <section className="ops-panel ops-span-2" aria-labelledby="ops-h-heat">
              <h2 id="ops-h-heat">Cluster heatmap by day</h2>
              <p className="ops-hint">Requests raised per cluster per day. Arrow keys move between cells.</p>
              <Heatmap
                rows={view.heatmap.rows}
                cols={view.heatmap.cols}
                values={view.heatmap.values}
                title="Requests by cluster and day"
                desc="Heatmap: each row is a cluster, each column a day in the window, darker means more requests raised."
                colLabelEvery={Math.max(1, Math.ceil(view.dayKeys.length / 10))}
                emptyText="No cluster activity in this window."
              />
            </section>

            <section className="ops-panel" aria-labelledby="ops-h-donut">
              <h2 id="ops-h-donut">Part categories</h2>
              <p className="ops-hint">Share of requests by the category of the catalogue part they name.</p>
              <DonutChart
                items={view.donut}
                title="Part categories"
                desc="Share of requests by part category in the window."
                centerValue={view.rows.length}
                centerLabel="requests"
                emptyText="No requests in this window yet."
              />
            </section>

            <section className="ops-panel" aria-labelledby="ops-h-unmatched">
              <h2 id="ops-h-unmatched">Unmatched search terms</h2>
              <p className="ops-hint">
                What factories asked for that the catalogue could not match. Each one is a catalogue or alias gap.
              </p>
              <BarChart
                items={view.unmatched}
                title="Top unmatched search terms"
                desc="Most frequent part descriptions factories typed that did not match a catalogue part."
                valueFormat={(v) => fmtNum(v) + " req"}
                emptyText="Every request in this window matched a part."
              />
            </section>

            <section className="ops-panel" aria-labelledby="ops-h-dq">
              <h2 id="ops-h-dq">Data quality</h2>
              <p className="ops-hint">Records that need cleaning before they can be trusted.</p>
              <QualityList items={view.quality} />
              <p className="ops-foot">
                Stock checks come from <code>/metrics/quality</code>, rates use the stock row count. Unreadable dates
                are counted from the requests list.
              </p>
            </section>
          </div>

          <RequestsTable view={view} />

          <aside className="ops-assume" aria-label="Assumptions">
            <p>
              <strong>How figures are computed.</strong> Downtime avoided assumes a{" "}
              {fmtNum(view.kpis.baselineHours, 0)}-hour manual sourcing baseline per delivered request, valued at each
              factory&apos;s downtime cost per hour as recorded by the API. Both are assumptions to replace with
              measured values. Dates are UTC. The window ends on the latest activity in the data.
            </p>
          </aside>
        </>
      )}
    </div>
  );
}
