// Pure model for the Ops console. Input is the live API payloads only; nothing here invents a
// number. Part categories come from the part record (GET /parts), never from the request text.
import { DAY_MS, dayKey, dayList, median, num, startOfUtcDay, toMs } from "./format.js";

export const STAGES = ["open", "matched", "held", "accepted", "dispatched", "delivered", "closed"];
export const STAGE_LABEL = {
  open: "Open",
  matched: "Matched",
  held: "Held",
  accepted: "Accepted",
  dispatched: "Dispatched",
  delivered: "Delivered",
  closed: "Closed",
};
export const TOP_HEATMAP_CLUSTERS = 8;
export const TOP_UNMATCHED = 8;
export const TABLE_PAGE = 100;

// Violet-led palette from the theme, plus a neutral for unmatched requests.
export const CATEGORY_COLORS = {
  bearing: "#6d28d9",
  belt: "#b45309",
  sensor: "#a78bfa",
  valve: "#b91c1c",
  motor: "#d97706",
  gearbox: "#c4b5fd",
  seal: "#4c1d95",
  other: "#5b4e7a",
  unmatched: "#8b7fa8",
};

/** Category for a request: the catalogue part's category, or "unmatched" when there is no part_id. */
export function categoryFor(partId, part) {
  if (!partId) return "unmatched";
  const c = String(part?.category ?? "").toLowerCase();
  return CATEGORY_COLORS[c] ? c : "other";
}

export function indexById(list) {
  const map = new Map();
  for (const item of list) {
    if (item && item.id != null) map.set(String(item.id), item);
  }
  return map;
}

/** Turns API request rows into the shape the charts use. Rows without a readable created_at are dropped. */
export function normalizeRequests(list, factoriesById, partsById) {
  const rows = [];
  let dropped = 0;
  for (const r of list) {
    if (!r || typeof r !== "object") {
      dropped++;
      continue;
    }
    const created = toMs(r.created_at);
    if (created == null) {
      dropped++;
      continue;
    }
    const updated = toMs(r.updated_at) ?? created;
    const history = (Array.isArray(r.history) ? r.history : [])
      .map((h) => ({ at: toMs(h?.at), from: h?.from ?? null, to: h?.to ?? null }))
      .filter((h) => h.at != null && h.to)
      .sort((a, b) => a.at - b.at);
    const status = String(r.status || "open");
    const deliveredEvent = history.find((h) => h.to === "delivered");
    const deliveredAt = deliveredEvent
      ? deliveredEvent.at
      : ["delivered", "closed"].includes(status)
        ? updated
        : null;
    const factoryId = String(r.factory_id ?? "");
    const factory = factoriesById.get(factoryId);
    const partId = r.part_id ? String(r.part_id) : null;
    rows.push({
      id: String(r.id ?? ""),
      factoryId,
      clusterId: String(factory?.cluster_id || "unassigned"),
      partQuery: String(r.part_query ?? "").replace(/\s+/g, " ").trim(),
      partId,
      category: categoryFor(partId, partId ? partsById.get(partId) : null),
      urgency: String(r.urgency || "planned"),
      status,
      created,
      updated,
      deliveredAt,
      history,
    });
  }
  return { rows, dropped };
}

/** The latest timestamp in the data. The window ends here, so old demo data still shows figures. */
export function anchorOf(rows) {
  let max = null;
  for (const r of rows) {
    for (const t of [r.created, r.updated, r.deliveredAt]) {
      if (t != null && (max == null || t > max)) max = t;
    }
  }
  return max ?? Date.now();
}

export function windowRows(rows, anchor, days) {
  const start = startOfUtcDay(anchor) - (days - 1) * DAY_MS;
  return rows.filter((r) => r.created >= start);
}

export function dailyCounts(rows, dayKeys, tsOf) {
  const index = new Map(dayKeys.map((d, i) => [d, i]));
  const out = new Array(dayKeys.length).fill(0);
  for (const r of rows) {
    const t = tsOf(r);
    if (t == null) continue;
    const i = index.get(dayKey(t));
    if (i !== undefined) out[i]++;
  }
  return out;
}

/** True when the request has reached `stage`, either through its history or by its current status. */
export function reached(row, stage) {
  if (row.history.some((h) => h.to === stage)) return true;
  const i = STAGES.indexOf(stage);
  const j = STAGES.indexOf(row.status);
  return i >= 0 && j >= 0 && j >= i;
}

function stageTimes(win) {
  const durations = {};
  for (const r of win) {
    for (let k = 0; k < r.history.length - 1; k++) {
      const stage = r.history[k].to;
      const hours = (r.history[k + 1].at - r.history[k].at) / 36e5;
      if (hours < 0) continue;
      (durations[stage] = durations[stage] || []).push(hours);
    }
  }
  return STAGES.filter((s) => s !== "closed" && durations[s]?.length).map((s) => ({
    label: STAGE_LABEL[s],
    value: Math.round(median(durations[s]) * 10) / 10,
  }));
}

function unmatchedTerms(win) {
  const counts = new Map();
  for (const r of win) {
    const isUnmatched =
      r.status === "no_match" || (r.partId == null && !reached(r, "matched") && r.status !== "cancelled");
    if (!isUnmatched) continue;
    const key = r.partQuery.toLowerCase();
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_UNMATCHED)
    .map(([label, value]) => ({ label, value }));
}

const CATEGORY_NAME = { unmatched: "Unmatched" };
const titleCase = (c) => CATEGORY_NAME[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

/** Quality rows from /metrics/quality plus the local unreadable-date count. Rates use each check's base. */
export function qualityItems(quality, rawCount, dropped) {
  const stockTotal = num(quality?.stock_total);
  return [
    {
      name: "Unmatched stock",
      note: "Stock rows with no catalogue match",
      count: num(quality?.unmatched_stock?.count),
      base: stockTotal,
    },
    {
      name: "Duplicate stock rows",
      note: "Extra rows with the same supplier, name and quantity",
      count: num(quality?.duplicates?.extra_rows),
      base: stockTotal,
    },
    {
      name: "Unit conflicts",
      note: "Sheet unit disagrees with the catalogue unit",
      count: num(quality?.unit_conflicts?.count),
      base: stockTotal,
    },
    {
      name: "Stale listings",
      note: "Listing past its expiry date",
      count: num(quality?.stale_listings?.count),
      base: stockTotal,
    },
    {
      name: "Unreadable dates",
      note: "Requests skipped because created_at could not be read",
      count: dropped,
      base: rawCount,
    },
  ];
}

/** Builds every figure the Ops page shows from the loaded inputs and the selected window. */
export function buildOpsView({ ops, quality, requests, clusters, factories, parts, days }) {
  const factoriesById = indexById(factories);
  const partsById = indexById(parts);
  const clustersById = indexById(clusters);
  const { rows, dropped } = normalizeRequests(requests, factoriesById, partsById);
  const anchor = anchorOf(rows);
  const today = dayKey(anchor);
  const dayKeys = dayList(anchor, days);
  const win = windowRows(rows, anchor, days);

  const labels = {
    factory: (id) => factoriesById.get(id)?.name || id || "–",
    cluster: (id) => (id === "unassigned" ? "Unassigned" : clustersById.get(id)?.name || id),
  };

  const totals = ops?.totals ?? {};
  let matchRate = num(ops?.match_rate);
  if (matchRate != null && matchRate > 1) matchRate = matchRate / 100;

  const kpis = {
    open: num(totals.open),
    held: num(totals.held),
    requestsTotal: num(totals.requests),
    deliveredToday: rows.filter((r) => r.deliveredAt != null && dayKey(r.deliveredAt) === today).length,
    medianHours: num(ops?.median_request_to_delivery_hours),
    matchRate,
    inrAvoided: num(ops?.downtime_cost_avoided_inr),
    hoursAvoided: num(ops?.downtime_hours_avoided),
    baselineHours: num(ops?.baseline_wait_hours),
    stale: num(ops?.stale_listings),
    createdDaily: dailyCounts(win, dayKeys, (r) => r.created),
    deliveredDaily: dailyCounts(rows, dayKeys, (r) => r.deliveredAt),
  };

  const topClusters = [...win.reduce((m, r) => m.set(r.clusterId, (m.get(r.clusterId) || 0) + 1), new Map())]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_HEATMAP_CLUSTERS)
    .map(([id]) => id);

  const donutCounts = {};
  for (const r of win) donutCounts[r.category] = (donutCounts[r.category] || 0) + 1;

  return {
    anchor,
    today,
    days,
    dayKeys,
    labels,
    rows: win,
    allRows: rows,
    rawCount: requests.length,
    dropped,
    kpis,
    trend: {
      labels: dayKeys.map((d) => d.slice(5)),
      created: dailyCounts(win, dayKeys, (r) => r.created),
      delivered: dailyCounts(rows, dayKeys, (r) => r.deliveredAt),
    },
    funnel: STAGES.map((s) => ({ label: STAGE_LABEL[s], value: win.filter((r) => reached(r, s)).length })),
    sidePaths: {
      noMatch: win.filter((r) => r.status === "no_match").length,
      cancelled: win.filter((r) => r.status === "cancelled").length,
    },
    stageTimes: stageTimes(win),
    heatmap: {
      rows: topClusters.map(labels.cluster),
      cols: dayKeys.map((d) => d.slice(5)),
      values: topClusters.map((cid) =>
        dailyCounts(
          win.filter((r) => r.clusterId === cid),
          dayKeys,
          (r) => r.created
        )
      ),
    },
    donut: Object.entries(donutCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([category, value]) => ({
        label: titleCase(category),
        value,
        color: CATEGORY_COLORS[category],
      })),
    unmatched: unmatchedTerms(win),
    quality: qualityItems(quality, requests.length, dropped),
    statuses: [...new Set(rows.map((r) => r.status))].sort(),
  };
}

/** Table rows after the search, status filter and sort. */
export function tableRows(view, { query, status, sort }) {
  const q = query.trim().toLowerCase();
  let out = view.rows.filter((r) => status === "all" || r.status === status);
  if (q) {
    out = out.filter((r) =>
      [r.id, view.labels.factory(r.factoryId), view.labels.cluster(r.clusterId), r.partQuery, r.category, r.status]
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }
  const value = (r) => sortValue(r, sort.key, view.labels);
  return [...out].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x < y) return -1 * sort.dir;
    if (x > y) return 1 * sort.dir;
    return 0;
  });
}

function sortValue(r, key, labels) {
  switch (key) {
    case "id":
      return r.id;
    case "factory":
      return labels.factory(r.factoryId);
    case "cluster":
      return labels.cluster(r.clusterId);
    case "part":
      return r.partQuery;
    case "category":
      return r.category;
    case "urgency":
      return r.urgency;
    case "status":
      return r.status;
    case "created":
      return r.created;
    case "hours":
      return r.deliveredAt != null ? (r.deliveredAt - r.created) / 36e5 : -1;
    default:
      return "";
  }
}

const CSV_HEADER = [
  "request_id",
  "factory",
  "cluster",
  "part_requested",
  "category",
  "urgency",
  "status",
  "created_utc",
  "hours_to_deliver",
];

/** Guards against spreadsheet formula injection and quotes fields that need it. */
export function csvCell(value) {
  let s = value == null ? "" : String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function requestsToCsv(rows, labels) {
  const lines = [CSV_HEADER.join(",")];
  for (const r of rows) {
    const hours = r.deliveredAt != null ? Math.round(((r.deliveredAt - r.created) / 36e5) * 10) / 10 : "";
    lines.push(
      [
        r.id,
        labels.factory(r.factoryId),
        labels.cluster(r.clusterId),
        r.partQuery,
        r.category,
        r.urgency,
        r.status,
        new Date(r.created).toISOString(),
        hours,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  return "\ufeff" + lines.join("\r\n") + "\r\n";
}
