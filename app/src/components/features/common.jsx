// Small presentational pieces shared by the feature components. Theme tokens only.

export function Alert({ kind = "info", role = "status", children }) {
  return (
    <div className={`alert alert-${kind}`} role={role}>
      <span className="alert-icon" aria-hidden="true">
        {kind === "danger" || kind === "warning" ? "!" : "i"}
      </span>
      <div className="alert-body">{children}</div>
    </div>
  );
}

export function EmptyState({ icon = "○", title, children }) {
  return (
    <div className="empty-state">
      <span className="empty-state-icon" aria-hidden="true">{icon}</span>
      <p className="empty-state-title">{title}</p>
      {children ? <p className="empty-state-text">{children}</p> : null}
    </div>
  );
}

export function Loading({ children = "Loading…" }) {
  return <p className="feat-status" role="status" aria-live="polite">{children}</p>;
}

export function Field({ label, htmlFor, hint, children }) {
  return (
    <div className="field">
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint ? <p className="help">{hint}</p> : null}
    </div>
  );
}
