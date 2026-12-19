import "./Form.css";

// Shared form and status primitives used by the factory and supplier pages.

const TONE_CLASS = {
  danger: "alert-danger",
  error: "alert-danger",
  warn: "alert-warning",
  warning: "alert-warning",
  info: "alert-info",
  success: "alert-success",
};

/** Inline message box. Renders nothing when there is no text. */
export function Alert({ tone = "danger", role = "status", children, id, className = "" }) {
  if (children === null || children === undefined || children === "" || children === false) return null;
  return (
    <div id={id} className={`alert ${TONE_CLASS[tone] || TONE_CLASS.danger} ${className}`.trim()} role={role}>
      {children}
    </div>
  );
}

/** Per-field validation message, announced to screen readers. */
export function FieldError({ id, children }) {
  if (!children) return null;
  return <Alert id={id} tone="danger" role="alert">{children}</Alert>;
}

/** A labelled field: label, control, optional help text and error. */
export function Field({ id, label, hint, error, children, className = "" }) {
  return (
    <div className={`field ${className}`.trim()}>
      <label className="label" htmlFor={id}>{label}</label>
      {children}
      {hint ? <small id={`${id}-help`} className="muted-note">{hint}</small> : null}
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

/** Consent checkbox. The parent blocks submit until `checked` is true. */
export function ConsentBox({ id, checked, onChange, text, error }) {
  return (
    <div className="consent-field">
      <label className="consent-label" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <span>{text}</span>
      </label>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  );
}

/** Request or stock status pill. Colour comes from the .badge-<status> rules in theme.css. */
export function Badge({ status, labels }) {
  const text = (labels && labels[status]) || status || "—";
  return <span className={`badge badge-${status}`} data-status={status}>{text}</span>;
}
