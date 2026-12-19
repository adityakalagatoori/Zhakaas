import { useId, useRef } from "react";
import { PAD, VIEW_H, VIEW_W, fitView, project } from "../../lib/mapModel.js";

const ARROWS = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"];

// Picks the largest round distance that fits under 110 px, as the legacy map did.
function scaleBar(scale) {
  const pxPerKm = scale / 111;
  const options = [0.5, 1, 2, 5, 10, 20, 50];
  let km = options[0];
  for (const c of options) if (c * pxPerKm <= 110) km = c;
  const len = km * pxPerKm;
  return { km, len };
}

/** One cluster's SVG: grid, centre, flows, factory and supplier dots, scale bar. */
export default function ClusterPanel({ model, cluster, selectedKey, onSelect, onClear }) {
  const id = useId();
  const svgRef = useRef(null);
  const factories = model.factories.filter((f) => f.cluster_id === cluster.id);
  const suppliers = model.suppliers.filter((s) => s.cluster_id === cluster.id);
  const links = model.links.filter((l) => l.to.cluster_id === cluster.id);

  const planeOf = (p) => project(p.lat, p.lng, cluster.lat, cluster.lng);
  const fit = fitView([{ x: 0, y: 0 }, ...factories.map(planeOf), ...suppliers.map(planeOf)]);
  const hub = fit.toSvg({ x: 0, y: 0 });
  const bar = scaleBar(fit.scale);
  const captionId = `cap-${id.replace(/[^A-Za-z0-9_-]/g, "")}`;

  const onNodeKey = (e, key) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(key);
    } else if (ARROWS.includes(e.key)) {
      e.preventDefault();
      const nodes = Array.from(svgRef.current?.querySelectorAll(".map-node") || []);
      const i = nodes.findIndex((n) => n.dataset.key === key);
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
      const next = nodes[(i + step + nodes.length) % nodes.length];
      next?.focus();
    } else if (e.key === "Escape") {
      onClear();
    }
  };

  const renderNode = (item, isFactory) => {
    const xy = fit.toSvg(planeOf(item));
    const key = `${isFactory ? "factory" : "supplier"}:${item.id}`;
    const verified = item.verified === true;
    const cls = isFactory ? "node-factory" : `node-supplier ${verified ? "verified" : "unverified"}`;
    const label = `${isFactory ? "Factory" : "Supplier"}: ${item.name}, ${cluster.name}. Press Enter for details.`;
    return (
      <g
        key={key}
        className={`map-node ${cls}`}
        role="button"
        tabIndex={0}
        aria-pressed={selectedKey === key}
        aria-label={label}
        data-key={key}
        transform={`translate(${xy.x.toFixed(1)} ${xy.y.toFixed(1)})`}
        onClick={() => onSelect(key)}
        onKeyDown={(e) => onNodeKey(e, key)}
      >
        <title>{`${item.name} (${isFactory ? "factory" : "supplier"})`}</title>
        <circle r={13} className="map-hit" />
        <circle r={11} className="map-halo" />
        {isFactory ? (
          <circle r={5} className="map-shape" />
        ) : (
          <polygon points="0,-7 7,0 0,7 -7,0" className="map-shape" />
        )}
      </g>
    );
  };

  const hubXY = { x: hub.x.toFixed(1), y: hub.y.toFixed(1) };
  return (
    <figure className="map-panel" data-cluster={cluster.id}>
      <figcaption id={captionId}>
        {`${cluster.name}${cluster.city ? " · " + cluster.city : ""} · ${factories.length} factories, ${suppliers.length} suppliers`}
      </figcaption>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        role="group"
        aria-labelledby={captionId}
        className="map-svg"
        focusable="false"
      >
        <rect x={0} y={0} width={VIEW_W} height={VIEW_H} className="map-bg" />
        {[1, 2, 3].map((i) => (
          <g key={i}>
            <line x1={(VIEW_W / 4) * i} y1={0} x2={(VIEW_W / 4) * i} y2={VIEW_H} className="map-grat" />
            <line x1={0} y1={(VIEW_H / 4) * i} x2={VIEW_W} y2={(VIEW_H / 4) * i} className="map-grat" />
          </g>
        ))}
        <g className="map-flows">
          {links.map((link) => {
            const a = fit.toSvg(planeOf(link.from));
            const b = fit.toSvg(planeOf(link.to));
            return (
              <line
                key={`${link.from.id}>${link.to.id}`}
                x1={a.x.toFixed(1)}
                y1={a.y.toFixed(1)}
                x2={b.x.toFixed(1)}
                y2={b.y.toFixed(1)}
                className="map-flow"
              >
                <title>{`${link.count} active request(s): ${link.from.name} to ${link.to.name}`}</title>
              </line>
            );
          })}
        </g>
        <g className="map-hub" transform={`translate(${hubXY.x} ${hubXY.y})`}>
          <title>{`${cluster.name} cluster centre`}</title>
          <circle r={9} className="map-hub-ring" />
          <circle r={3} className="map-hub-dot" />
        </g>
        <g className="map-nodes">
          {factories.map((f) => renderNode(f, true))}
          {suppliers.map((s) => renderNode(s, false))}
        </g>
        <g className="map-scale" transform={`translate(${PAD} ${VIEW_H - 18})`}>
          <line x1={0} y1={0} x2={bar.len} y2={0} />
          <line x1={0} y1={-4} x2={0} y2={4} />
          <line x1={bar.len} y1={-4} x2={bar.len} y2={4} />
          <text x={0} y={-8}>{`${bar.km} km`}</text>
        </g>
      </svg>
    </figure>
  );
}

