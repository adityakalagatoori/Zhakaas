import { URGENCY_LABEL } from "../../lib/labels.js";
import { FieldError } from "../Form.jsx";

/** Three toggle buttons for the request urgency. */
export default function UrgencyPicker({ value, onChange, error }) {
  return (
    <fieldset className="field urgency-field">
      <legend className="label">Urgency <span lang="hi">[कितनी जल्दी]</span></legend>
      <div className="urgency-group" role="group" aria-describedby={error ? "urgency-error" : undefined}>
        {Object.entries(URGENCY_LABEL).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`btn ${value === key ? "btn-primary" : ""}`.trim()}
            aria-pressed={value === key}
            onClick={() => onChange(key)}
          >
            {label}
          </button>
        ))}
      </div>
      <FieldError id="urgency-error">{error}</FieldError>
    </fieldset>
  );
}
