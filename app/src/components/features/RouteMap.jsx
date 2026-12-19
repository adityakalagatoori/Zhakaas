// Pure SVG drawing of a pickup route: factory -> stops in visit order -> factory.
// Longitude is scaled by cos(latitude) so the map is not stretched.

function round1(v) {
  return Math.round(v * 10) / 10;
}

/** Project factory and stops onto a canvas. Returns { factory: {x,y}, points: [{x,y,label}] }. */
export function projectRoute(factory, stops, width = 600, height = 380, pad = 36) {
  const all = [factory, ...stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
  const kx = Math.cos((factory.lat * Math.PI) / 180);
  const lats = all.map((p) => p.lat);
  const lngs = all.map((p) => p.lng * kx);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 1e-6;
  const spanLng = maxLng - minLng || 1e-6;
  const scale = Math.min((width - 2 * pad) / spanLng, (height - 2 * pad) / spanLat);
  const offX = (width - spanLng * scale) / 2;
  const offY = (height - spanLat * scale) / 2;
  const toXY = (p) => ({
    x: round1(offX + (p.lng * kx - minLng) * scale),
    y: round1(offY + (maxLat - p.lat) * scale),
  });
  return {
    factory: toXY(factory),
    points: stops.map((s) => ({ ...toXY(s), label: String(s.supplier_id ?? "") })),
  };
}

export default function RouteMap({ route, width = 600, height = 380 }) {
  const byId = new Map((route.stops || []).map((s) => [s.supplier_id, s]));
  const ordered = (route.order || []).map((id) => byId.get(id)).filter(Boolean);
  const proj = projectRoute(route.factory, ordered, width, height);
  const trail = [proj.factory, ...proj.points, proj.factory].map((p) => `${p.x},${p.y}`).join(" ");

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="pr-svg"
      role="img"
      aria-label={`Pickup route, ${ordered.length} stops, ${route.total_km} km`}
    >
      <rect x={0} y={0} width={width} height={height} className="pr-canvas" />
      <polyline points={trail} className="pr-line" />
      {proj.points.map((p, i) => (
        <g key={`${p.label}-${i}`}>
          <circle cx={p.x} cy={p.y} r={7} className="pr-stop" />
          <text x={p.x + 10} y={p.y - 8} className="pr-label">{`${i + 1}. ${p.label}`}</text>
        </g>
      ))}
      <rect x={proj.factory.x - 8} y={proj.factory.y - 8} width={16} height={16} className="pr-factory" />
    </svg>
  );
}
