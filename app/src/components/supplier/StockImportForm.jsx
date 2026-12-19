import { useState } from "react";
import { ApiError, isNetworkError, post } from "../../lib/api.js";
import { Alert, ConsentBox, Field } from "../Form.jsx";
import { STOCK_CONSENT_TEXT } from "./StockAddForm.jsx";

const MAX_TEXT = 60000;

/** Bulk paste: POST /stock/import with X-Consent. Shows the ingest report and the rejected rows. */
export default function StockImportForm({ supplierId, onSaved }) {
  const [source, setSource] = useState("sheet");
  const [text, setText] = useState("");
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState({});
  const [alert, setAlert] = useState(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null); // { report, rejected, rejectedTotal, stored }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const errs = {};
    const body = text.trim();
    if (!body) errs.text = "Paste at least one row. [कम से कम एक पंक्ति चिपकाएं]";
    else if (body.length > MAX_TEXT) errs.text = "Too long. Import in batches under 60 KB. [60 KB से छोटे हिस्सों में भेजें]";
    if (!consent) errs.consent = "Tick the consent box before importing. [सहमति बॉक्स चुनें]";
    setErrors(errs);
    setAlert(null);
    if (Object.keys(errs).length) return;

    setBusy(true);
    try {
      // The API takes the supplier in the ?supplier_id= query and in the JSON body; both are sent.
      const res = await post(
        "/stock/import",
        { supplier_id: supplierId, source, text: body },
        { consent: true, query: { supplier_id: supplierId } },
      );
      setReport({
        report: res?.report || {},
        rejected: Array.isArray(res?.rejected) ? res.rejected : [],
        rejectedTotal: Number.isFinite(res?.rejected_total) ? res.rejected_total : (res?.rejected || []).length,
        stored: res?.stored,
      });
      setAlert({ tone: "success", text: "Import finished. Review rejected rows below. [आयात पूरा हुआ]" });
      setText("");
      setConsent(false);
      onSaved();
    } catch (err) {
      if (isNetworkError(err)) {
        setAlert({ tone: "danger", text: "Cannot reach SpareSetu right now. Nothing was imported. [कनेक्शन नहीं — कुछ आयात नहीं हुआ]" });
      } else if (err instanceof ApiError && err.status === 400 && err.fields && err.fields.text) {
        setErrors((prev) => ({ ...prev, text: String(err.fields.text) }));
      } else {
        setAlert({ tone: "danger", text: err?.message || "Import failed. Try again. [आयात विफल]" });
      }
    } finally {
      setBusy(false);
    }
  }

  const r = report?.report;
  return (
    <article className="card">
      <h2>Bulk paste</h2>
      <p className="muted">Paste rows from a sheet (tab or comma separated) or SMS text, one item per line.</p>
      <form className="form-stack" onSubmit={submit} noValidate>
        <Field id="import-source" label="Source">
          <select id="import-source" className="select" name="source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="sheet">Sheet / ledger</option>
            <option value="sms">SMS text</option>
          </select>
        </Field>
        <Field id="import-text" label="Rows" error={errors.text}>
          <textarea
            id="import-text"
            className="textarea"
            name="text"
            rows={8}
            maxLength={MAX_TEXT}
            placeholder={"6205 2RS bearing, 4-6, pcs\nB52 belt x2 nos\nsensor PR30 -"}
            value={text}
            aria-invalid={errors.text ? "true" : undefined}
            onChange={(e) => { setText(e.target.value); setErrors((p) => ({ ...p, text: undefined })); }}
          />
        </Field>
        <ConsentBox
          id="import-consent"
          checked={consent}
          text={STOCK_CONSENT_TEXT}
          error={errors.consent}
          onChange={(v) => { setConsent(v); setErrors((p) => ({ ...p, consent: undefined })); }}
        />
        <Alert tone={alert?.tone} role="status">{alert?.text}</Alert>
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Importing… [आयात हो रहा है]" : "Import"}</button>
        </div>
      </form>

      {report ? (
        <div className="import-report" aria-live="polite">
          <h3>Ingest report</h3>
          <dl className="stat-grid">
            <div><dt>Accepted</dt><dd>{r?.accepted ?? 0}</dd></div>
            <div><dt>Rejected</dt><dd>{r?.rejected ?? report.rejectedTotal}</dd></div>
            <div><dt>Duplicates merged</dt><dd>{r?.duplicates_merged ?? 0}</dd></div>
            <div><dt>Ranges resolved</dt><dd>{r?.ranges_resolved ?? 0}</dd></div>
          </dl>
          {report.rejected.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <caption>Rejected rows{report.rejectedTotal > report.rejected.length ? ` (showing ${report.rejected.length} of ${report.rejectedTotal})` : ""}</caption>
                <thead>
                  <tr><th scope="col">Row</th><th scope="col">Text</th><th scope="col">Reason</th></tr>
                </thead>
                <tbody>
                  {report.rejected.map((row, i) => (
                    <tr key={`${row.line ?? i}-${i}`}>
                      <td>{row.line ?? "—"}</td>
                      <td>{row.raw ?? row.text ?? ""}</td>
                      <td>{row.reason ?? "Rejected"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
