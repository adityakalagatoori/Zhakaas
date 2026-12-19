import { Link, useParams } from "react-router-dom";
import { featureBySlug } from "./registry.js";
import { EmptyState } from "../../components/features/common.jsx";
import "../../styles/features.css";

export default function FeaturePage() {
  const { name } = useParams();
  const feature = featureBySlug(name);

  if (!feature) {
    return (
      <section className="feat-page">
        <nav><Link to="/features" className="feat-back">← All features</Link></nav>
        <h1>Feature not found</h1>
        <EmptyState title="Nothing to show">
          There is no feature called "{name}". Choose one from the feature list.
        </EmptyState>
      </section>
    );
  }

  const { Component, title, summary } = feature;
  return (
    <article className="feat-page">
      <nav><Link to="/features" className="feat-back">← All features</Link></nav>
      <header>
        <h1>{title}</h1>
        <p className="muted">{summary}</p>
      </header>
      <Component />
    </article>
  );
}
