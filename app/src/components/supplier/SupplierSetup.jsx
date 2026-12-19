import { useState } from "react";
import { Alert, Field } from "../Form.jsx";

export const SUPPLIER_ID_RE = /^S-[A-Za-z0-9-]{1,30}$/;

/** Asks for the supplier ID once. The ID is then kept in this browser. */
export default function SupplierSetup({ hidden, onOpen }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(null);

  function submit(e) {
    e.preventDefault();
    const id = value.trim();
    if (!SUPPLIER_ID_RE.test(id)) {
      setError("Use the format S-001. [S-001 जैसा फॉर्मेट लिखें]");
      return;
    }
    setError(null);
    onOpen(id);
  }

  return (
    <section id="setup" className="card setup-card" aria-labelledby="setup-title" hidden={hidden}>
      <h2 id="setup-title">Supplier ID <span lang="hi">[आपकी सप्लायर आईडी]</span></h2>
      <form className="form-stack" onSubmit={submit} noValidate>
        <Field id="supplier-id" label="Your supplier ID" error={error}>
          <input
            id="supplier-id"
            className="input"
            name="supplier_id"
            required
            maxLength={32}
            pattern="S-[A-Za-z0-9-]+"
            placeholder="S-001"
            autoComplete="off"
            value={value}
            aria-invalid={error ? "true" : undefined}
            aria-describedby={error ? "supplier-id-error" : undefined}
            onChange={(e) => setValue(e.target.value)}
          />
        </Field>
        <div>
          <button type="submit" className="btn btn-primary">Open portal</button>
        </div>
      </form>
    </section>
  );
}
