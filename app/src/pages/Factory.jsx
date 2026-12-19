import { useEffect, useState } from "react";
import { get } from "../lib/api.js";
import { asArray } from "../lib/portalFormat.js";
import FactoryPicker from "../components/factory/FactoryPicker.jsx";
import RequestForm from "../components/factory/RequestForm.jsx";
import RequestTracker from "../components/factory/RequestTracker.jsx";
import RequestHistory from "../components/factory/RequestHistory.jsx";
import "../components/factory/factory.css";

const FACTORY_KEY = "sparesetu.factoryId";

const TABS = [
  { key: "request", label: "New request [नया अनुरोध]" },
  { key: "tracker", label: "Track request [अनुरोध देखें]" },
  { key: "history", label: "History [इतिहास]" },
];

function readSavedFactory() {
  try {
    return localStorage.getItem(FACTORY_KEY);
  } catch {
    return null;
  }
}

function writeSavedFactory(id) {
  try {
    if (id) localStorage.setItem(FACTORY_KEY, id);
    else localStorage.removeItem(FACTORY_KEY);
  } catch {
    /* private mode: keep the choice for this visit only */
  }
}

export default function Factory() {
  const [factories, setFactories] = useState([]);
  const [factoriesState, setFactoriesState] = useState("loading"); // loading | ok | error
  const [factoriesError, setFactoriesError] = useState(null);
  const [supplierNames, setSupplierNames] = useState(() => new Map());
  const [factoryId, setFactoryId] = useState(readSavedFactory);
  const [needsChoice, setNeedsChoice] = useState(null);
  const [tab, setTab] = useState("request");
  const [target, setTarget] = useState(null); // { id, notice } for the tracker
  const [historyKey, setHistoryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    get("/factories")
      .then((body) => {
        if (cancelled) return;
        setFactories(asArray(body, ["factories", "items"]).filter((f) => f && f.id));
        setFactoriesState("ok");
      })
      .catch((err) => {
        if (cancelled) return;
        setFactoriesState("error");
        setFactoriesError(err?.message || "Could not load factories.");
      });
    // Supplier names are only for display. If this fails, offers show the supplier ID instead.
    get("/suppliers")
      .then((body) => {
        if (cancelled) return;
        const map = new Map();
        for (const s of asArray(body, ["suppliers", "items"])) if (s && s.id) map.set(s.id, s.name || s.id);
        setSupplierNames(map);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Only a factory that exists in the API is used. A stale saved ID is ignored.
  const factory = factories.find((f) => f.id === factoryId) || null;
  const activeId = factory ? factory.id : null;
  const rate = factory && Number.isFinite(factory.downtime_cost_per_hour_inr) ? factory.downtime_cost_per_hour_inr : null;

  let loadError = null;
  if (factoriesState === "error") {
    loadError = `Factory list could not be loaded: ${factoriesError} [फैक्ट्री सूची लोड नहीं हुई]`;
  } else if (factoriesState === "ok" && factories.length === 0) {
    loadError = "No factories are registered yet. [अभी कोई फैक्ट्री दर्ज नहीं है]";
  }

  function onFactoryChange(id) {
    setFactoryId(id);
    writeSavedFactory(id);
    setNeedsChoice(id ? null : "Choose your factory to continue. [आगे बढ़ने के लिए फैक्ट्री चुनें]");
  }

  function openTracker(id, notice = null) {
    setTarget({ id, notice });
    setTab("tracker");
  }

  function onCreated(req) {
    setHistoryKey((k) => k + 1);
    openTracker(req.id, "Request created. We are searching nearby stock. [अनुरोध बन गया — पास का स्टॉक खोजा जा रहा है]");
  }

  return (
    <div className="factory-page">
      <header className="page-intro">
        <h1>Factory portal <span lang="hi">[फैक्ट्री पोर्टल]</span></h1>
        <p>
          Find a missing spare part nearby and cut line downtime.{" "}
          <span lang="hi">[पास में पार्ट खोजें और बंद लाइन चालू करें]</span>
        </p>
      </header>

      <FactoryPicker
        factories={factories}
        factoryId={factory ? factory.id : null}
        onChange={onFactoryChange}
        loadError={loadError}
        needsChoice={needsChoice}
      />

      <nav id="factory-tabs" className="tabs" aria-label="Factory portal sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`tab ${tab === t.key ? "is-active" : ""}`.trim()}
            aria-pressed={tab === t.key}
            aria-controls={`panel-${t.key}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <RequestForm hidden={tab !== "request"} factoryId={activeId} rate={rate} onCreated={onCreated} />
      <RequestTracker
        hidden={tab !== "tracker"}
        target={target}
        factoryId={activeId}
        supplierNames={supplierNames}
        onOpen={(id) => openTracker(id, null)}
        onChanged={() => setHistoryKey((k) => k + 1)}
      />
      <RequestHistory
        hidden={tab !== "history"}
        factoryId={activeId}
        refreshKey={historyKey}
        onTrack={(id) => openTracker(id, null)}
      />
    </div>
  );
}
