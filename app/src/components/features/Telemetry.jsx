// Pre-Breakdown Alert. Reads GET /api/v1/features/telemetry/alerts/{factory_id} and
// /drafts/{factory_id}; a person confirms a draft with POST /drafts/{draft_id}/confirm.
// Nothing here orders anything: a draft stays "draft" until a named person confirms it.
import { useEffect, useState } from "react";
import { describeError, featureGet, featurePost, isAbort } from "./featureApi.js";
import { Alert, EmptyState, Field } from "./common.jsx";
import Sparkline from "./Sparkline.jsx";

const POLL_MS = 5000;
const FACTORY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const CHANNEL_LABEL = {
  vibration_rms: "Vibration RMS (g)",
  temperature_c: "Temperature (°C)",
  current_a: "Current (A)",
};
const LEVEL_LABEL = { normal: "Normal", watch: "Watch", warning: "Warning" };
const LEVEL_RANK = { warning: 0, watch: 1, normal: 2 };

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function MachineCard({ m }) {
  const level = m.level || "normal";
  const ch = m.channel || "vibration_rms";
  const series = (m.series && m.series[ch]) || [];
  const base = m.baseline && m.baseline[ch];
  const band = base ? { centre: base.reference_mean, halfWidth: 4 * base.reference_sd } : null;
  const z = m.z_by_channel ? m.z_by_channel[ch] : null;
  return (
    <article className={`tlm-card tlm-card--${level}`} data-machine={m.machine_id}>
      <header className="tlm-card-head">
        <h3 className="tlm-machine">{m.machine_id}</h3>
        <span className={`tlm-pill tlm-pill--${level}`}>{LEVEL_LABEL[level] || level}</span>
      </header>
      <div className="tlm-spark-wrap">
        <Sparkline values={series} band={band} label={`${m.machine_id} ${CHANNEL_LABEL[ch] || ch}`} />
      </div>
      <dl className="tlm-meta">
        <dt>Watching</dt><dd>{CHANNEL_LABEL[ch] || ch}</dd>
        <dt>Consecutive anomalies</dt><dd>{String(m.consecutive_anomalies || 0)}</dd>
        <dt>Score (z)</dt><dd>{z == null ? "—" : Number(z).toFixed(2)}</dd>
        <dt>Since</dt><dd>{fmtTime(m.since)}</dd>
      </dl>
      {m.draft_request_id ? (
        <p className="tlm-draft-note">
          Draft request <code>{m.draft_request_id}</code> (planned, not confirmed)
        </p>
      ) : null}
    </article>
  );
}

export default function Telemetry() {
  const [factoryInput, setFactoryInput] = useState("F-001");
  const [factory, setFactory] = useState("F-001");
  const [actor, setActor] = useState("");
  const [alerts, setAlerts] = useState(null);
  const [drafts, setDrafts] = useState(null);
  const [status, setStatus] = useState({ text: "", error: false });
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!FACTORY_RE.test(factory)) {
      setAlerts(null);
      setDrafts(null);
      setStatus({ text: 'Factory id must be letters, digits, "-" or "_".', error: true });
      return undefined;
    }
    let cancelled = false;
    let controller = null;
    const enc = encodeURIComponent(factory);
    const run = async () => {
      if (controller) controller.abort();
      controller = new AbortController();
      setLoading(true);
      try {
        const [a, d] = await Promise.all([
          featureGet("telemetry", `/alerts/${enc}`, { signal: controller.signal }),
          featureGet("telemetry", `/drafts/${enc}`, { signal: controller.signal }),
        ]);
        if (cancelled) return;
        const count = Array.isArray(a.items) ? a.items.length : 0;
        setAlerts(a);
        setDrafts(d);
        setStatus({ text: `Updated ${new Date().toLocaleTimeString()} · ${count} warning(s)`, error: false });
      } catch (err) {
        if (cancelled || isAbort(err)) return;
        setAlerts(null);
        setDrafts(null);
        setStatus({
          text: `Could not load alerts: ${describeError(err, "Telemetry is unavailable right now.")}`,
          error: true,
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    run();
    const id = window.setInterval(run, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      if (controller) controller.abort();
    };
  }, [factory, reloadKey]);

  async function confirmDraft(draftId) {
    const name = actor.trim();
    if (!name) {
      setStatus({ text: "Enter your name before confirming a draft.", error: true });
      return;
    }
    try {
      await featurePost("telemetry", `/drafts/${encodeURIComponent(draftId)}/confirm`, { actor: name });
      setStatus({ text: `${draftId} confirmed by ${name}`, error: false });
      setReloadKey((k) => k + 1);
    } catch (err) {
      setStatus({ text: `Could not confirm ${draftId}: ${describeError(err)}`, error: true });
    }
  }

  const machines = alerts && Array.isArray(alerts.machines)
    ? [...alerts.machines].sort(
      (a, b) =>
        (LEVEL_RANK[a.level] ?? 3) - (LEVEL_RANK[b.level] ?? 3) ||
        String(a.machine_id).localeCompare(String(b.machine_id)),
    )
    : [];
  const draftItems = drafts && Array.isArray(drafts.items) ? drafts.items : [];

  function onFactorySubmit(e) {
    e.preventDefault();
    setFactory(factoryInput.trim());
  }

  return (
    <section className="tlm" aria-labelledby="tlm-title">
      <header className="tlm-head">
        <div>
          <h2 id="tlm-title" className="tlm-title">Pre-Breakdown Alert</h2>
          <p className="tlm-lede">Machines drifting from their own baseline. Drafts wait for a person to confirm.</p>
        </div>
        <form className="tlm-controls" onSubmit={onFactorySubmit}>
          <Field label="Factory ID" htmlFor="tlm-factory">
            <input
              id="tlm-factory"
              className="input"
              type="text"
              maxLength={40}
              pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}"
              value={factoryInput}
              onChange={(e) => setFactoryInput(e.target.value)}
            />
          </Field>
          <button className="btn" type="submit" disabled={loading}>Refresh</button>
        </form>
      </header>

      <p className={`tlm-status-line${status.error ? " tlm-status-line--error" : ""}`} role="status" aria-live="polite">
        {status.text}
      </p>

      {alerts && !machines.length ? (
        <EmptyState title="No readings yet">No readings for this factory yet.</EmptyState>
      ) : null}
      {!alerts && status.error && !loading ? (
        <Alert kind="danger" role="alert">Telemetry is unavailable right now.</Alert>
      ) : null}
      {machines.length ? (
        <div className="tlm-grid">
          {machines.map((m) => <MachineCard key={m.machine_id} m={m} />)}
        </div>
      ) : null}

      <h3 className="tlm-sub">Draft spare-part requests</h3>
      <ul className="tlm-drafts">
        {draftItems.length ? draftItems.map((d) => (
          <li key={d.id} className="tlm-draft">
            <code>{d.id}</code>
            {` ${d.machine_id} · ${d.part_query} · urgency ${d.urgency} · `}
            <span className="tlm-status">{d.status}</span>{" "}
            {d.status === "draft" ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => confirmDraft(d.id)}
                data-draft={d.id}
              >
                Confirm draft
              </button>
            ) : (
              <span className="tlm-muted">{`confirmed by ${d.confirmed_by || "—"}`}</span>
            )}
          </li>
        )) : (
          <li className="tlm-muted">No drafts. Nothing needs confirming.</li>
        )}
      </ul>

      <div className="tlm-confirm">
        <Field label="Your name (to confirm)" htmlFor="tlm-actor">
          <input
            id="tlm-actor"
            className="input"
            type="text"
            maxLength={80}
            value={actor}
            onChange={(e) => setActor(e.target.value)}
          />
        </Field>
      </div>
    </section>
  );
}
