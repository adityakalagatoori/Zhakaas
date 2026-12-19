// Geometry and data model for the cluster map. Pure functions, no DOM. The planar projection and
// haversine distance are the same ones web/js/map.js used.

export const VIEW_W = 480;
export const VIEW_H = 340;
export const PAD = 52;
const KM_PER_DEG = 111;
export const ACTIVE = new Set(["open", "matched", "held", "accepted", "dispatched"]);
export const KIND_LABEL = { factory: "Factory stock", dealer: "Dealer", repair_shop: "Repair shop" };

export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Equirectangular projection around a reference point; x is scaled by cos(lat0). Units are degrees of arc. */
export function project(lat, lng, lat0, lng0) {
  const k = Math.cos((lat0 * Math.PI) / 180);
  return { x: (lng - lng0) * k, y: lat - lat0 };
}

/** Fits planar points into the view with one uniform scale, so the aspect ratio is kept. */
export function fitView(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 0.03);
  const spanY = Math.max(maxY - minY, 0.03);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const scale = Math.min((VIEW_W - 2 * PAD) / spanX, (VIEW_H - 2 * PAD) / spanY);
  return {
    scale,
    toSvg: (p) => ({
      x: VIEW_W / 2 + (p.x - cx) * scale,
      y: VIEW_H / 2 - (p.y - cy) * scale,
    }),
  };
}

export function validCoord(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

/** Keeps the fields the map needs; malformed rows are skipped rather than plotted. */
function toPoint(raw, role) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? "").trim();
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!id || !validCoord(lat, lng)) return null;
  return {
    ...raw,
    id,
    kind: role,
    supplier_kind: String(raw.kind ?? ""),
    cluster_id: String(raw.cluster_id ?? ""),
    lat,
    lng,
    name: String(raw.name ?? id),
  };
}

/** Builds the plotted model: clusters, factories, suppliers and the active supplier-to-factory flows. */
export function buildMapModel({ clusters, factories, suppliers, requests }) {
  const factoryPoints = factories.map((f) => toPoint(f, "factory")).filter(Boolean);
  const supplierPoints = suppliers.map((s) => toPoint(s, "supplier")).filter(Boolean);
  const clusterList = clusters
    .map((c) => ({
      id: String(c?.id ?? ""),
      name: String(c?.name ?? c?.id ?? ""),
      city: String(c?.city ?? ""),
      lat: Number(c?.lat),
      lng: Number(c?.lng),
    }))
    .filter((c) => c.id && validCoord(c.lat, c.lng));

  const fById = new Map(factoryPoints.map((f) => [f.id, f]));
  const sById = new Map(supplierPoints.map((s) => [s.id, s]));
  const links = new Map();
  for (const r of requests) {
    if (!ACTIVE.has(r?.status)) continue;
    const f = fById.get(String(r.factory_id ?? ""));
    const s = sById.get(String(r.assigned_supplier_id ?? ""));
    if (!f || !s || f.cluster_id !== s.cluster_id) continue; // flows are drawn only inside one cluster
    const key = `${s.id}>${f.id}`;
    const prev = links.get(key);
    links.set(key, { from: s, to: f, count: (prev ? prev.count : 0) + 1 });
  }
  return {
    clusters: clusterList,
    factories: factoryPoints,
    suppliers: supplierPoints,
    links: [...links.values()],
  };
}

/** Details for the selected dot, as label/value rows. */
export function detailFor(model, item, cluster) {
  const isFactory = item.kind === "factory";
  const dist = haversineKm({ lat: cluster.lat, lng: cluster.lng }, item);
  const rows = [
    ["Kind", isFactory ? "Factory (buyer)" : KIND_LABEL[item.supplier_kind] || "Supplier"],
    ["Cluster", cluster.name],
    ["Distance from cluster centre", `${dist.toFixed(1)} km`],
    ["Verified", isFactory ? "Not applicable (buyer)" : item.verified === true ? "Verified" : "Not verified"],
  ];
  if (isFactory) {
    const verified = model.suppliers.filter((s) => s.cluster_id === cluster.id && s.verified === true);
    const nearest = verified.map((s) => ({ s, d: haversineKm(item, s) })).sort((x, y) => x.d - y.d)[0];
    rows.push([
      "Nearest verified supplier",
      nearest ? `${nearest.s.name}, ${nearest.d.toFixed(1)} km` : "None in this cluster",
    ]);
  } else {
    const rel = Number(item.reliability_score);
    if (Number.isFinite(rel)) rows.push(["Reliability", `${Math.round(rel * 100)}%`]);
    const disp = Number(item.avg_dispatch_hours);
    if (Number.isFinite(disp)) rows.push(["Average dispatch", `${disp} h`]);
  }
  return { name: item.name, rows };
}
