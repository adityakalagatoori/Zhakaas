import { Link } from "react-router-dom";
import { FEATURES } from "./registry.js";
import "../../styles/features.css";

export default function FeaturesIndex() {
  return (
    <section className="feat-page feat-index" aria-labelledby="features-title">
      <header>
        <p className="feat-eyebrow">SpareSetu</p>
        <h1 id="features-title">Features</h1>
        <p className="muted">Ten live tools on the SpareSetu API. Each one reads or writes real data and shows an honest message when it cannot.</p>
      </header>
      <ul className="feat-index-grid">
        {FEATURES.map((f, i) => (
          <li key={f.slug}>
            <Link to={`/features/${f.slug}`} className="card feat-tile">
              <span className="feat-tile-num" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
              <h2 className="feat-tile-title">{f.title}</h2>
              <p className="muted">{f.summary}</p>
              <span className="feat-tile-go">Open feature →</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
