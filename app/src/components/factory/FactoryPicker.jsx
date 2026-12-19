import { Alert, Field } from "../Form.jsx";
import { fmtRupees } from "../../lib/portalFormat.js";

/** Factory select card. Shows the chosen factory's name, cluster and downtime rate. */
export default function FactoryPicker({ factories, factoryId, onChange, loadError, needsChoice }) {
  const current = factories.find((f) => f.id === factoryId) || null;
  const meta = current
    ? `${current.name || current.id} · ${current.cluster_id || "cluster not set"} · Downtime cost ${fmtRupees(
        Number.isFinite(current.downtime_cost_per_hour_inr) ? current.downtime_cost_per_hour_inr : null,
      )} per hour [प्रति घंटे उत्पादन नुकसान]`
    : "Pick your factory to see its downtime cost. [अपनी फैक्ट्री चुनें]";

  return (
    <section id="factory-picker" className="card" aria-labelledby="factory-picker-title">
      <h2 id="factory-picker-title">Your factory <span lang="hi">[आपकी फैक्ट्री]</span></h2>
      <Field id="factory-select" label={<>Factory <span lang="hi">[फैक्ट्री]</span></>}>
        <select id="factory-select" className="select" value={factoryId || ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Select your factory [अपनी फैक्ट्री चुनें]</option>
          {factories.map((f) => (
            <option key={f.id} value={f.id}>{`${f.name || f.id} · ${f.id}`}</option>
          ))}
        </select>
      </Field>
      <p className="muted-note">{meta}</p>
      <Alert tone="danger" role="alert">{loadError}</Alert>
      <Alert tone="warn">{needsChoice}</Alert>
    </section>
  );
}
