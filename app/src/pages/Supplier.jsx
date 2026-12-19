import { useCallback, useEffect, useState } from "react";
import { get } from "../lib/api.js";
import { asArray, maskPhone } from "../lib/portalFormat.js";
import { Alert } from "../components/Form.jsx";
import SupplierSetup, { SUPPLIER_ID_RE } from "../components/supplier/SupplierSetup.jsx";
import StockAddForm from "../components/supplier/StockAddForm.jsx";
import StockImportForm from "../components/supplier/StockImportForm.jsx";
import IncomingRequests from "../components/supplier/IncomingRequests.jsx";
import StockHealth from "../components/supplier/StockHealth.jsx";
import "../components/supplier/supplier.css";

const STORE_KEY = "sparesetu.supplierId";

const TABS = [
  { key: "stock", label: "Stock entry" },
  { key: "requests", label: "Incoming requests" },
  { key: "health", label: "Listing health" },
];

function readSavedSupplier() {
  try {
    const saved = localStorage.getItem(STORE_KEY);
    return saved && SUPPLIER_ID_RE.test(saved) ? saved : null;
  } catch {
    return null;
  }
}

export default function Supplier() {
  const [supplierId, setSupplierId] = useState(readSavedSupplier);
  const [supplier, setSupplier] = useState(null);
  const [lookup, setLookup] = useState({ state: "idle", error: null }); // idle | loading | ok | missing | error
  const [tab, setTab] = useState("stock");
  const [stockVersion, setStockVersion] = useState(0);
  const [requestCount, setRequestCount] = useState(0);
  const [problemCount, setProblemCount] = useState(0);

  // Supplier details come from the supplier list. Nothing is invented if the call fails.
  useEffect(() => {
    if (!supplierId) return undefined;
    let cancelled = false;
    setLookup({ state: "loading", error: null });
    get("/suppliers")
      .then((body) => {
        if (cancelled) return;
        const found = asArray(body, ["suppliers", "items"]).find((s) => s && s.id === supplierId) || null;
        setSupplier(found);
        setLookup({ state: found ? "ok" : "missing", error: null });
      })
      .catch((err) => {
        if (cancelled) return;
        setSupplier(null);
        setLookup({ state: "error", error: err?.message || "Could not load supplier details." });
      });
    return () => { cancelled = true; };
  }, [supplierId]);

  const onRequestCount = useCallback((n) => setRequestCount(n), []);
  const onProblemCount = useCallback((n) => setProblemCount(n), []);
  const bumpStock = useCallback(() => setStockVersion((v) => v + 1), []);

  function openPortal(id) {
    try {
      localStorage.setItem(STORE_KEY, id);
    } catch {
      /* private mode: the ID is used for this visit only */
    }
    setSupplierId(id);
    setTab("stock");
  }

  function switchSupplier() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch {
      /* nothing saved */
    }
    setSupplierId(null);
    setSupplier(null);
    setLookup({ state: "idle", error: null });
  }

  const title = supplier ? supplier.name : supplierId ? `Supplier ${supplierId}` : "Set up your supplier ID";
  const meta = supplier
    ? `${(supplier.kind || "supplier").replace("_", " ")} · ${supplier.cluster_id || "cluster unknown"}`
    : null;

  return (
    <div className="supplier-page">
      <header className="page-head">
        <div>
          <p className="muted">Supplier and dealer portal</p>
          <h1>{title}</h1>
          {meta ? <p className="muted">{meta}</p> : null}
        </div>
        <div className="inline-badges">
          {supplier?.verified ? <span className="sp-badge sp-badge-ok">Verified</span> : null}
          {supplier?.contact_phone ? <span className="muted">{`Phone ${maskPhone(supplier.contact_phone)}`}</span> : null}
          {supplierId ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={switchSupplier}>Change supplier ID</button>
          ) : null}
        </div>
      </header>

      {supplier && !supplier.verified ? (
        <Alert tone="warn" role="status">
          Unverified supplier: factories see a warning and your offers rank lower until verification.
        </Alert>
      ) : null}
      {lookup.state === "missing" ? (
        <Alert tone="warn" role="status">{`Supplier ${supplierId} was not found. Check the ID with your SpareSetu contact.`}</Alert>
      ) : null}
      {lookup.state === "error" ? (
        <Alert tone="danger" role="alert">{`Could not load supplier details: ${lookup.error} [सप्लायर विवरण लोड नहीं हुए]`}</Alert>
      ) : null}

      {!supplierId ? <SupplierSetup onOpen={openPortal} /> : null}

      {supplierId ? (
        <>
          <nav className="tabs" role="tablist" aria-label="Supplier screens">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                id={`tab-${t.key}`}
                className={`tab ${tab === t.key ? "is-active" : ""}`.trim()}
                aria-selected={tab === t.key}
                aria-controls={`screen-${t.key}`}
                tabIndex={tab === t.key ? 0 : -1}
                onClick={() => setTab(t.key)}
              >
                {t.label}
                {t.key === "requests" ? <span className="sp-badge sp-badge-muted">{requestCount}</span> : null}
                {t.key === "health" ? <span className="sp-badge sp-badge-warn">{problemCount}</span> : null}
              </button>
            ))}
          </nav>

          <section id="screen-stock" role="tabpanel" aria-labelledby="tab-stock" className="grid-2" hidden={tab !== "stock"}>
            <StockAddForm supplierId={supplierId} onSaved={bumpStock} />
            <StockImportForm supplierId={supplierId} onSaved={bumpStock} />
          </section>

          <IncomingRequests hidden={tab !== "requests"} supplierId={supplierId} onCount={onRequestCount} />
          <StockHealth hidden={tab !== "health"} supplierId={supplierId} version={stockVersion} onCount={onProblemCount} />
        </>
      ) : null}
    </div>
  );
}
