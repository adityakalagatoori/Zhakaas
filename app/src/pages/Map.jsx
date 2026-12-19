import { useCallback, useMemo, useState } from "react";
import { getList } from "../lib/payloads.js";
import { useLoad } from "../lib/useLoad.js";
import { buildMapModel, detailFor } from "../lib/mapModel.js";
import ClusterPanel from "../components/map/ClusterPanel.jsx";
import "../styles/map.css";

// Live inputs only. A failed call shows an error state with a retry; nothing is drawn from guesses.
async function loadMapInputs() {
  const [clusters, factories, suppliers, requests] = await Promise.all([
    getList("/clusters", "clusters"),
    getList("/factories", "factories"),
    getList("/suppliers", "suppliers"),
    getList("/requests", "requests"),
  ]);
  return { clusters, factories, suppliers, requests };
}

const LEGEND = [
  { cls: "lg-factory-shape", label: "Factory (buyer)", icon: "circle" },
  { cls: "lg-verified", label: "Verified supplier", icon: "diamond" },
  { cls: "lg-unverified", label: "Supplier, not verified", icon: "diamond" },
  { cls: "lg-flow", label: "Active request, supplier to factory", icon: "flow" },
  { cls: "lg-hub", label: "Cluster centre", icon: "hub" },
];

function LegendIcon({ icon, cls }) {
  if (icon === "flow") {
    return (
      <svg width="26" height="16" viewBox="0 0 26 16" aria-hidden="true" focusable="false">
        <line x1="1" y1="8" x2="25" y2="8" className={`map-legend-${cls}`} />
      </svg>
    );
  }
  if (icon === "diamond") {
    return (
      <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
        <polygon points="10,3 17,10 10,17 3,10" className={`map-legend-${cls}`} />
      </svg>
    );
  }
  const r = icon === "hub" ? 3 : 5;
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle cx="10" cy="10" r={r} className={`map-legend-${cls}`} />
    </svg>
  );
}

export default function MapPage() {
  const loader = useCallback(loadMapInputs, []);
  const { phase, data, error, busy, reload } = useLoad(loader);
  const model = useMemo(() => (data ? buildMapModel(data) : null), [data]);
  const [selectedKey, setSelectedKey] = useState(null);

  const selected = useMemo(() => {
    if (!model || !selectedKey) return null;
    const [kind, id] = selectedKey.split(/:(.+)/);
    const list = kind === "factory" ? model.factories : model.suppliers;
    const item = list.find((x) => x.id === id);
    const cluster = item && model.clusters.find((c) => c.id === item.cluster_id);
    return item && cluster ? detailFor(model, item, cluster) : null;
  }, [model, selectedKey]);

  const clear = () => setSelectedKey(null);

  return (
    <section className="map-root" aria-labelledby="map-title">
      <header className="map-head">
        <p className="eyebrow">Cluster map</p>
        <h2 id="map-title">Where the parts are, and where they are needed</h2>
        <p className="map-intro">
          Industrial clusters, drawn from the factory and supplier coordinates. Each panel is scaled to its own
          cluster, so compare distances within a panel. Select a dot to see its details. Dashed lines are active
          requests moving from a supplier to a factory. Use Tab to reach each dot, Enter to select it, and arrow
          keys to move between dots.
        </p>
      </header>

      {phase === "loading" && (
        <p className="map-status" role="status">
          Loading map data from the API…
        </p>
      )}

      {(phase === "error" || phase === "stale") && (
        <div className={`map-error ${phase === "error" ? "is-hard" : ""}`} role="alert">
          <p>
            {phase === "error"
              ? "The map needs the live API, which did not respond. Nothing is drawn from an older copy."
              : "The last refresh failed. The map below is from the previous load."}
            {error ? ` Reason: ${error.message}` : ""}
          </p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={reload} disabled={busy}>
            {busy ? "Retrying…" : "Retry"}
          </button>
        </div>
      )}

      {model && (
        <div className="map-layout">
          <div className="map-stage">
            <div className="map-grid">
              {model.clusters.map((cluster) => (
                <ClusterPanel
                  key={cluster.id}
                  model={model}
                  cluster={cluster}
                  selectedKey={selectedKey}
                  onSelect={setSelectedKey}
                  onClear={clear}
                />
              ))}
            </div>

            <ul className="map-legend" aria-label="Map legend">
              {LEGEND.map((item) => (
                <li key={item.label}>
                  <LegendIcon icon={item.icon} cls={item.cls} />
                  {item.label}
                </li>
              ))}
            </ul>

            <p className="map-status" role="status">
              {model.factories.length + model.suppliers.length === 0
                ? "No plottable factories or suppliers in the API yet."
                : `${model.factories.length} factories and ${model.suppliers.length} suppliers plotted. ${model.links.length} active request flow(s) shown. Panels are each scaled to their own cluster.`}
            </p>
          </div>

          <aside className="map-card" aria-live="polite" aria-label="Selected point details">
            {selected ? (
              <>
                <h3>{selected.name}</h3>
                <dl className="map-card-grid">
                  {selected.rows.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
                <button type="button" className="map-card-close" onClick={clear}>
                  Clear selection
                </button>
              </>
            ) : (
              <p className="muted">Select a dot to see its details.</p>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
