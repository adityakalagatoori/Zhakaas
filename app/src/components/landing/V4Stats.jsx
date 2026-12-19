import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { gsap } from "gsap";
import { get } from "../../lib/api.js";
import { formatIndian, prefersReducedMotion, useReveal } from "../../lib/scroll.js";
import "./V4Stats.css";

const METRICS_TIMEOUT_MS = 8000;

// Tiles, in the original order. `key` names a value derived from the ops metrics below.
const TILES = [
  { key: "factories", label: "Factories served", note: "Plants that sent at least one request", decimals: 0, unit: "" },
  { key: "parts", label: "Parts matched", note: "Requests matched to a verified part", decimals: 0, unit: "" },
  { key: "hours", label: "Median hours to delivery", note: "From request to delivered", decimals: 1, unit: " hrs" },
  { key: "downtime", label: "Downtime hours avoided", note: "Line-down hours saved by fast sourcing", decimals: 0, unit: " hrs" },
  { key: "suppliers", label: "Suppliers onboarded", note: "Verified spares and dispatch partners", decimals: 0, unit: "" },
  { key: "districts", label: "Districts covered", note: "Industrial clusters on the network", decimals: 0, unit: "" },
];

/**
 * Maps GET /metrics/ops to tile values. A key is absent when the payload does not carry it,
 * so the tile shows the empty state instead of an invented number.
 * factories and suppliers are not in the ops payload, so they stay empty.
 */
export function deriveStats(metrics) {
  const out = {};
  if (!metrics || typeof metrics !== "object") return out;
  const requests = Number(metrics.totals?.requests) || 0;
  if (requests > 0 && typeof metrics.match_rate === "number") {
    out.parts = Math.round(metrics.match_rate * requests);
  }
  if (typeof metrics.median_request_to_delivery_hours === "number") {
    out.hours = metrics.median_request_to_delivery_hours;
  }
  if (typeof metrics.downtime_hours_avoided === "number") {
    out.downtime = Math.round(metrics.downtime_hours_avoided);
  }
  if (Array.isArray(metrics.by_cluster)) {
    out.districts = metrics.by_cluster.filter((r) => r && r.cluster_id && r.cluster_id !== "unknown").length;
  }
  return out;
}

// Counts up once the figure is on screen. An IntersectionObserver decides visibility, so the
// count does not depend on ScrollTrigger positions measured before the live values arrived.
// Under reduced motion, or without IntersectionObserver, the final value is written at once.
function CountUp({ value, decimals, unit }) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof value !== "number") return undefined;
    const suffix = unit || "";
    const finalText = formatIndian(value, decimals) + suffix;
    if (prefersReducedMotion() || typeof IntersectionObserver === "undefined") {
      el.textContent = finalText;
      return undefined;
    }

    el.textContent = formatIndian(0, decimals) + suffix;
    let tween = null;
    const io = new IntersectionObserver((entries) => {
      if (tween || !entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const proxy = { v: 0 };
      tween = gsap.to(proxy, {
        v: value,
        duration: 1.2,
        ease: "power3.out",
        onUpdate: () => {
          el.textContent = formatIndian(proxy.v, decimals) + suffix;
        },
        onComplete: () => {
          el.textContent = finalText;
        },
      });
    }, { threshold: 0.5 });
    io.observe(el);

    return () => {
      io.disconnect();
      tween?.kill();
      el.textContent = finalText;
    };
  }, [value, decimals, unit]);

  return (
    <span ref={ref} className="v4-stats__num">
      {typeof value === "number" ? formatIndian(value, decimals) + (unit || "") : "\u2014"}
    </span>
  );
}

export default function V4Stats() {
  const rootRef = useRef(null);
  // "loading" | "ready" | "unavailable"
  const [status, setStatus] = useState("loading");
  const [values, setValues] = useState({});

  useReveal(rootRef);

  useEffect(() => {
    // A slow or silent API shows the empty state after the timeout instead of spinning forever.
    const ac = new AbortController();
    let active = true;
    const timer = window.setTimeout(() => ac.abort(), METRICS_TIMEOUT_MS);
    get("/metrics/ops", { signal: ac.signal })
      .then((data) => {
        if (!active) return;
        setValues(deriveStats(data));
        setStatus("ready");
      })
      .catch(() => {
        if (!active) return;
        setValues({});
        setStatus("unavailable");
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      active = false;
      window.clearTimeout(timer);
      ac.abort();
    };
  }, []);

  const anyValue = TILES.some((t) => typeof values[t.key] === "number");
  let notice = null;
  if (status === "loading") notice = "Loading live figures\u2026";
  else if (status === "unavailable") notice = "Live figures are unavailable right now, so no numbers are shown.";
  else if (!anyValue) notice = "The live feed has no figures yet.";

  return (
    <section ref={rootRef} className="v4-stats" aria-labelledby="v4-stats-title" data-v4-stats>
      <header className="v4-stats__head" data-reveal="up">
        <p className="v4-stats__eyebrow">Live from the SpareSetu network</p>
        <h2 className="v4-stats__title" id="v4-stats-title">Every hour a line stays down costs real money. Here is what we moved.</h2>
        {notice ? <p className="v4-stats__status" role="status">{notice}</p> : null}
      </header>

      <div className="v4-stats__grid" data-reveal-stagger>
        {TILES.map((t) => (
          <article key={t.key} className="v4-stats__tile" data-stat={t.key}>
            <span className="v4-stats__label">{t.label}</span>
            <CountUp value={values[t.key]} decimals={t.decimals} unit={t.unit} />
            <span className="v4-stats__note">{t.note}</span>
          </article>
        ))}
      </div>
    </section>
  );
}
