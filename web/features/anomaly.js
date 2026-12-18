/**
 * Counterfeit and anomaly check widget.
 *
 * mountAnomaly(root) renders a listing form into `root`. On submit it calls
 * POST /api/v1/features/anomaly/check and shows the risk score, reasons and the
 * recommended action. The result is a review flag only; no supplier is named or accused.
 * If the check cannot run, the listing is treated as hidden pending review.
 */

const ENDPOINT = "/api/v1/features/anomaly/check";

const ACTION_LABEL = {
  show: "Show listing",
  show_with_warning: "Show with warning",
  hide_pending_review: "Hide pending review",
};

const RULE_LABEL = {
  price_below_cluster_median: "Price vs cluster median",
  part_number_format: "Part number format",
  duplicate_listing: "Duplicate listing",
  quantity_jump: "Quantity jump",
  supplier_review_flag: "Supplier review flag",
};

const SAMPLES = {
  ordinary: {
    supplier_id: "S-101",
    category: "bearing",
    part_number: "6000",
    raw_name: "Deep groove ball bearing 6000",
    qty: "10",
    price_inr: "480",
  },
  price: {
    supplier_id: "S-102",
    category: "bearing",
    part_number: "6000",
    raw_name: "Bearing 6000 bulk lot",
    qty: "12",
    price_inr: "90",
  },
  partno: {
    supplier_id: "S-103",
    category: "belt",
    part_number: "A1016",
    raw_name: "V belt A 1016",
    qty: "4",
    price_inr: "310",
  },
};

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

function nowLocalIso() {
  const d = new Date();
  d.setSeconds(0, 0);
  return d.toISOString().replace(".000Z", "Z");
}

function fieldRow(id, label, input) {
  input.id = id;
  input.name = id;
  return el("div", { class: "anomaly-field" }, [el("label", { for: id, text: label }), input]);
}

function buildForm() {
  const category = el("select", {}, ["bearing", "belt", "sensor", "valve", "motor", "gearbox", "seal", "other"]
    .map((c) => el("option", { value: c, text: c })));
  const supplier = el("input", { type: "text", required: "", maxlength: "64", autocomplete: "off" });
  supplier.value = "";
  const partNumber = el("input", { type: "text", maxlength: "64", autocomplete: "off" });
  const rawName = el("input", { type: "text", maxlength: "300", autocomplete: "off" });
  const qty = el("input", { type: "number", min: "0", step: "1" });
  const price = el("input", { type: "number", min: "0", step: "1" });
  const observed = el("input", { type: "datetime-local" });

  const form = el("form", { class: "anomaly-form", novalidate: "" }, [
    fieldRow("anomaly-supplier", "Supplier ID", supplier),
    fieldRow("anomaly-category", "Category", category),
    fieldRow("anomaly-part", "Part number", partNumber),
    fieldRow("anomaly-name", "Listing text", rawName),
    fieldRow("anomaly-qty", "Quantity", qty),
    fieldRow("anomaly-price", "Price (INR)", price),
    fieldRow("anomaly-time", "Observed at", observed),
  ]);
  return { form, fields: { supplier, category, partNumber, rawName, qty, price, observed } };
}

function fillFields(fields, sample) {
  fields.supplier.value = sample.supplier_id;
  fields.category.value = sample.category;
  fields.partNumber.value = sample.part_number;
  fields.rawName.value = sample.raw_name;
  fields.qty.value = sample.qty;
  fields.price.value = sample.price_inr;
}

function toPayload(fields) {
  const observed = fields.observed.value ? new Date(fields.observed.value) : new Date();
  const num = (v) => (v === "" ? null : Number(v));
  return {
    listing: {
      supplier_id: fields.supplier.value.trim(),
      category: fields.category.value,
      part_number: fields.partNumber.value.trim() || null,
      raw_name: fields.rawName.value.trim(),
      qty: num(fields.qty.value),
      price_inr: num(fields.price.value),
      observed_at: observed.toISOString().replace(".000Z", "Z"),
    },
    peers: [],
  };
}

function renderResult(out, result) {
  out.replaceChildren();
  const action = result.recommended_action;
  const score = Math.max(0, Math.min(100, Number(result.risk_score) || 0));

  const meter = el("div", { class: "anomaly-meter", role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(score), "aria-label": "Risk score" }, [
    el("span", { class: "anomaly-meter-fill", style: `width:${score}%` }),
  ]);
  out.append(
    el("div", { class: "anomaly-head" }, [
      el("span", { class: `anomaly-badge anomaly-${action}`, text: ACTION_LABEL[action] || action }),
      el("span", { class: "anomaly-score", text: `Risk ${score}/100 (${result.risk_level})` }),
    ]),
    meter,
  );

  if (!result.reasons || result.reasons.length === 0) {
    out.append(el("p", { class: "anomaly-clear", text: "No anomaly patterns found. Listing can be shown." }));
  } else {
    out.append(el("ul", { class: "anomaly-reasons" }, result.reasons.map((r) =>
      el("li", {}, [
        el("strong", { text: RULE_LABEL[r.rule] || r.rule }),
        el("span", { text: ` (+${r.weight}): ${r.message}` }),
      ]))));
  }
  out.append(el("p", { class: "anomaly-note", text: result.note || "" }));
}

function renderUnavailable(out) {
  out.replaceChildren(
    el("div", { class: "anomaly-head" }, [
      el("span", { class: "anomaly-badge anomaly-hide_pending_review", text: ACTION_LABEL.hide_pending_review }),
    ]),
    el("p", {
      class: "anomaly-note",
      role: "alert",
      text: "The check could not run. Keep this listing hidden until it is checked.",
    }),
  );
}

export function mountAnomaly(root) {
  if (!root) return;
  root.classList.add("anomaly");
  root.replaceChildren();

  const { form, fields } = buildForm();
  fields.observed.value = nowLocalIso().slice(0, 16);

  const samples = el("div", { class: "anomaly-samples", role: "group", "aria-label": "Sample listings" },
    Object.entries({ ordinary: "Ordinary", price: "Low price", partno: "Bad part number" }).map(([key, label]) =>
      el("button", { type: "button", class: "anomaly-sample", "data-sample": key, text: label }),
    ));

  const submit = el("button", { type: "submit", class: "anomaly-submit", text: "Run check" });
  form.append(el("div", { class: "anomaly-actions" }, [submit]));

  const out = el("div", { class: "anomaly-result", "aria-live": "polite" });
  root.append(
    el("h3", { class: "anomaly-title", text: "Counterfeit and anomaly check" }),
    el("p", { class: "anomaly-lede", text: "Flags listings for human review before they are shown as available." }),
    samples,
    form,
    out,
  );

  samples.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-sample]");
    if (!btn) return;
    fillFields(fields, SAMPLES[btn.dataset.sample]);
    form.requestSubmit();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!fields.supplier.value.trim()) {
      out.replaceChildren(el("p", { class: "anomaly-note", role: "alert", text: "Enter a supplier ID to run the check." }));
      fields.supplier.focus();
      return;
    }
    submit.disabled = true;
    out.replaceChildren(el("p", { class: "anomaly-note", text: "Checking listing..." }));
    try {
      const resp = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(toPayload(fields)),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      renderResult(out, await resp.json());
    } catch (err) {
      renderUnavailable(out);
    } finally {
      submit.disabled = false;
    }
  });
}

export default mountAnomaly;
