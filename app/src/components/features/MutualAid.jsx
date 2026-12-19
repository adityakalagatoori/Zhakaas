// Mutual-Aid Pool. GET /api/v1/features/pool/{cluster_id}; POST /pledge, /borrow, /return.
// Fair use: a factory can borrow only what it pledged in the last 30 days, and every lender keeps one unit.
import { useEffect, useState } from "react";
import { describeError, errorCode, featureGet, featurePost, isAbort } from "./featureApi.js";
import { Alert, EmptyState, Field } from "./common.jsx";

const ID_RE = /^[A-Za-z]{1,3}-[A-Za-z0-9_-]{1,64}$/;
const BORROW_RE = /^BR-[A-Za-z0-9_-]{1,64}$/;
const MAX_QTY = 100000;

function validId(value, label) {
  if (!ID_RE.test(value)) throw new Error(`${label} must look like F-001 or P-BRG-25`);
  return value;
}

function validQty(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > MAX_QTY) throw new Error(`${label} must be a whole number from 1 to ${MAX_QTY}`);
  return n;
}

function validOnHand(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new Error("Units you hold must be a whole number from 0 to 1000000");
  return n;
}

function Table({ head, rows, empty }) {
  return (
    <div className="table-wrap">
      <table className="table ma-table">
        <thead>
          <tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length ? rows.map((cells, i) => (
            <tr key={i}>
              {cells.map((c, j) => <td key={j} data-label={head[j]}>{c}</td>)}
            </tr>
          )) : (
            <tr><td colSpan={head.length} className="ma-empty">{empty}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export default function MutualAid() {
  const [clusterInput, setClusterInput] = useState("C-001");
  const [cluster, setCluster] = useState("C-001");
  const [snapshot, setSnapshot] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [status, setStatus] = useState({ text: "", kind: "info" });
  const [lastBorrow, setLastBorrow] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [pledge, setPledge] = useState({ factory_id: "F-001", part_id: "P-BRG-25", qty: "1", on_hand: "3" });
  const [borrow, setBorrow] = useState({ factory_id: "F-002", part_id: "P-BRG-25", qty: "1" });
  const [ret, setRet] = useState({ factory_id: "F-002", borrow_id: "" });

  useEffect(() => {
    if (!ID_RE.test(cluster)) {
      setSnapshot(null);
      setLoadError("Enter a valid cluster id, e.g. C-001.");
      return undefined;
    }
    const controller = new AbortController();
    setLoadError("");
    featureGet("pool", `/${encodeURIComponent(cluster)}`, { signal: controller.signal })
      .then((snap) => setSnapshot(snap))
      .catch((err) => {
        if (isAbort(err)) return;
        setSnapshot(null);
        setLoadError(describeError(err, "The pool is unavailable right now."));
      });
    return () => controller.abort();
  }, [cluster, reloadKey]);

  const refresh = () => setReloadKey((k) => k + 1);

  function applyCluster(e) {
    e.preventDefault();
    const next = clusterInput.trim();
    setCluster(next);
    if (next === cluster) refresh();
  }

  async function act(fn, okText) {
    try {
      const result = await fn();
      setStatus({ text: okText(result), kind: "ok" });
      refresh();
    } catch (err) {
      const code = errorCode(err);
      setStatus({ text: `${code ? `${code}: ` : ""}${describeError(err, "Request failed.")}`, kind: "danger" });
    }
  }

  async function onPledge(e) {
    e.preventDefault();
    await act(async () => {
      const body = {
        factory_id: validId(pledge.factory_id.trim(), "Factory"),
        part_id: validId(pledge.part_id.trim(), "Part"),
        qty: validQty(pledge.qty, "Units to pledge"),
        on_hand: validOnHand(pledge.on_hand),
      };
      return featurePost("pool", "/pledge", body);
    }, (doc) => `Pledged ${doc.qty} unit(s) of ${doc.part_id} from ${doc.factory_id}.`);
  }

  async function onBorrow(e) {
    e.preventDefault();
    await act(async () => {
      const body = {
        factory_id: validId(borrow.factory_id.trim(), "Borrowing factory"),
        part_id: validId(borrow.part_id.trim(), "Part"),
        qty: validQty(borrow.qty, "Units needed"),
      };
      const res = await featurePost("pool", "/borrow", body);
      setLastBorrow(res.borrow_id);
      return res;
    }, (res) => `Borrowed ${res.qty} unit(s) as ${res.borrow_id} from ${(res.loans || []).length} lender(s).`);
  }

  async function onReturn(e) {
    e.preventDefault();
    await act(async () => {
      const borrowId = ret.borrow_id.trim() || lastBorrow;
      if (!BORROW_RE.test(borrowId)) throw new Error("Borrow id must look like BR-abc123");
      return featurePost("pool", "/return", {
        factory_id: validId(ret.factory_id.trim(), "Borrowing factory"),
        borrow_id: borrowId,
      });
    }, (res) => `Returned ${res.returned_qty} unit(s) of ${res.borrow_id}; stock is back in the pool.`);
  }

  const parts = snapshot && Array.isArray(snapshot.parts) ? snapshot.parts : [];
  const pledges = snapshot && Array.isArray(snapshot.pledges) ? snapshot.pledges : [];
  const loans = snapshot && Array.isArray(snapshot.active_loans) ? snapshot.active_loans : [];

  return (
    <section className="ma-root" aria-labelledby="ma-title">
      <header className="ma-header">
        <div>
          <p className="feat-eyebrow">Novel feature</p>
          <h2 id="ma-title">Mutual-Aid Pool</h2>
          <p className="muted">
            Factories in one cluster pledge spare parts they hold in excess. A factory in trouble borrows them for a
            while and returns them. Fair use: you can borrow only what you pledged in the last 30 days, and every
            lender keeps at least one unit.
          </p>
        </div>
        <form className="ma-cluster feat-form" onSubmit={applyCluster}>
          <Field label="Cluster" htmlFor="ma-cluster">
            <input id="ma-cluster" className="input" type="text" maxLength={80} autoComplete="off"
              placeholder="Cluster, e.g. C-001" value={clusterInput}
              onChange={(e) => setClusterInput(e.target.value)} />
          </Field>
          <button className="btn" type="submit">Refresh pool</button>
        </form>
      </header>

      {status.text ? (
        status.kind === "danger"
          ? <Alert kind="danger" role="alert">{status.text}</Alert>
          : <Alert kind="success" role="status">{status.text}</Alert>
      ) : null}
      {loadError ? <Alert kind="danger" role="alert">{loadError}</Alert> : null}

      <div className="ma-grid">
        <form className="card ma-card-form" onSubmit={onPledge} noValidate>
          <h3>Pledge spare stock</h3>
          <Field label="Factory" htmlFor="ma-p-factory">
            <input id="ma-p-factory" className="input" type="text" value={pledge.factory_id}
              onChange={(e) => setPledge({ ...pledge, factory_id: e.target.value })} />
          </Field>
          <Field label="Part" htmlFor="ma-p-part">
            <input id="ma-p-part" className="input" type="text" value={pledge.part_id}
              onChange={(e) => setPledge({ ...pledge, part_id: e.target.value })} />
          </Field>
          <Field label="Units to pledge" htmlFor="ma-p-qty" hint="Keep-one rule: you always keep at least one unit.">
            <input id="ma-p-qty" className="input" type="number" min="1" max={MAX_QTY} step="1" value={pledge.qty}
              onChange={(e) => setPledge({ ...pledge, qty: e.target.value })} />
          </Field>
          <Field label="Units you hold now" htmlFor="ma-p-onhand">
            <input id="ma-p-onhand" className="input" type="number" min="0" step="1" value={pledge.on_hand}
              onChange={(e) => setPledge({ ...pledge, on_hand: e.target.value })} />
          </Field>
          <button className="btn btn-primary" type="submit">Pledge to pool</button>
        </form>

        <form className="card ma-card-form" onSubmit={onBorrow} noValidate>
          <h3>Borrow from the pool</h3>
          <Field label="Borrowing factory" htmlFor="ma-b-factory">
            <input id="ma-b-factory" className="input" type="text" value={borrow.factory_id}
              onChange={(e) => setBorrow({ ...borrow, factory_id: e.target.value })} />
          </Field>
          <Field label="Part" htmlFor="ma-b-part">
            <input id="ma-b-part" className="input" type="text" value={borrow.part_id}
              onChange={(e) => setBorrow({ ...borrow, part_id: e.target.value })} />
          </Field>
          <Field label="Units needed" htmlFor="ma-b-qty" hint="Capped at units you pledged in the last 30 days, minus loans out.">
            <input id="ma-b-qty" className="input" type="number" min="1" max={MAX_QTY} step="1" value={borrow.qty}
              onChange={(e) => setBorrow({ ...borrow, qty: e.target.value })} />
          </Field>
          <button className="btn btn-primary" type="submit">Borrow</button>
        </form>

        <form className="card ma-card-form" onSubmit={onReturn} noValidate>
          <h3>Return a borrow</h3>
          <Field label="Borrowing factory" htmlFor="ma-r-factory">
            <input id="ma-r-factory" className="input" type="text" value={ret.factory_id}
              onChange={(e) => setRet({ ...ret, factory_id: e.target.value })} />
          </Field>
          <Field label="Borrow id" htmlFor="ma-r-borrow" hint="Shown after a successful borrow.">
            <input id="ma-r-borrow" className="input" type="text" placeholder="BR-…" value={ret.borrow_id}
              onChange={(e) => setRet({ ...ret, borrow_id: e.target.value })} />
          </Field>
          <button className="btn btn-primary" type="submit">Return</button>
        </form>
      </div>

      <p className="feat-status">Last borrow id: <code>{lastBorrow || "none yet"}</code></p>

      <h3 className="ma-subhead">Availability by part</h3>
      <Table
        head={["Part", "Pledged (open)", "Lent out", "Available"]}
        rows={parts.map((p) => [p.part_id, p.pledged_open, p.lent_out, p.available])}
        empty="No open pledges in this cluster yet."
      />

      <h3 className="ma-subhead">Pledges</h3>
      <Table
        head={["Pledge", "Lender", "Part", "Units", "Lent", "State"]}
        rows={pledges.map((p) => [p.id, p.factory_id, p.part_id, p.qty, p.lent_qty, p.open ? "open" : "expired"])}
        empty="No pledges yet."
      />

      <h3 className="ma-subhead">Active loans</h3>
      <Table
        head={["Borrow", "Borrower", "Lender", "Part", "Units"]}
        rows={loans.map((l) => [l.borrow_id, l.borrower_id, l.lender_id, l.part_id, l.qty])}
        empty="No active loans."
      />
      {!snapshot && !loadError ? <EmptyState title="Loading the pool">Fetching this cluster's pool.</EmptyState> : null}
    </section>
  );
}
