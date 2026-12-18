# SpareSetu API reference

Base path: `/api/v1`. JSON in and out. Source of truth for the routes: `CONTRACT.md` section 4.
Generated schema: `docs/openapi.json` (regenerate with `python scripts/export_openapi.py`).

All examples use synthetic values from `data/synthetic/` (`C-001`, `F-001`, `S-001`, `P-001`) or
obviously fake placeholders. No real phone numbers, IDs or personal data appear here. Response
bodies are trimmed to the fields that matter; the key names and types match `backend/src/api.py`
and `backend/src/workflow.py`.

## Common behaviour

### Error envelope

Every error uses the same shape (contract section 4):

```json
{
  "error": {
    "code": "validation_error",
    "message": "Request validation failed.",
    "fields": {"qty_needed": "Input should be greater than or equal to 1"}
  }
}
```

| HTTP | `error.code` | Meaning |
|---|---|---|
| 400 | `bad_request` | Malformed body, missing or invalid `Idempotency-Key`, unsupported content type, non-UTF-8 sheet |
| 400 | `validation_error` | Field validation failed (range, length, enum, pattern, missing required field); `fields` maps field name to message |
| 400 | `unknown_field` | Body or query has a field the contract does not define; `fields` names it and the value is not echoed |
| 400 | `pii_detected` | Text contains a phone number, Aadhaar, PAN or bank account number; `fields` names the field, the value is not echoed |
| 400 | `consent_required` | `POST /requests` or `POST /stock/import` sent without `X-Consent: true`; `fields` names `X-Consent`. Nothing is stored |
| 404 | `not_found` | Referenced cluster, supplier, factory or request does not exist |
| 409 | `conflict` | Illegal state transition, or `Idempotency-Key` reused with a different payload |
| 413 | `payload_too_large` | Body larger than 65,536 bytes (64 KB) |
| 429 | `rate_limited` | More than 120 requests per minute from one client IP; response has `Retry-After: 60` |

### Consent

`POST /requests` and `POST /stock/import` (all three content types) only run when the client sends the header

```http
X-Consent: true
```

The value is compared case-insensitively after trimming spaces; any other value, or no header, returns 400 with code `consent_required` before any other check (idempotency key, body, supplier lookup). The header is a per-request confirmation that the sender has the supplier's or factory's consent to record the request or stock, as CONTRACT.md section 7 requires. It is not stored on the record. `X-Consent` is listed in the CORS allowed headers, so browser clients can send it.

Consent is not checked on read routes, on `POST /stock` (single listing), `POST /parts/match`, transitions, or the factory and supplier creation routes.

### Response headers

Every response carries `X-Request-ID`. An incoming `X-Request-ID` is reused when it matches
`^[A-Za-z0-9._-]{8,64}$`; otherwise a new one is generated. Clients should log it.

### Phone masking and PII

Any outgoing field named `contact_phone`, `phone`, `mobile` or `phone_number` is masked to the
last two digits (`********20`). Inbound text containing a phone number, Aadhaar, PAN or bank
account number is rejected with 400 and code `pii_detected` (`personal identifiers (phone, Aadhaar, PAN, bank account) are not accepted`).

### ID format

IDs match `^[A-Za-z]{1,3}-[A-Za-z0-9_-]{1,64}$` (prefixes `C-`, `F-`, `S-`, `P-`, `R-`, `ST-`).
Request IDs are derived from `factory_id` and `Idempotency-Key`: `R-` plus 16 hex characters.

---

## 1. GET /health

Liveness probe.

**Request**: no body.

**Response 200**

```json
{"status": "ok", "time": "2026-12-18T10:00:00+00:00"}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | |
| 409 | No | |
| 413 | No | |
| 429 | Yes | Rate limit exceeded |

---

## 2. GET /clusters

List industrial clusters.

**Request**: no body.

**Response 200**

```json
{
  "items": [
    {"id": "C-001", "name": "MIDC Chakan", "city": "Pune", "lat": 18.76, "lng": 73.86}
  ]
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | |
| 409 | No | |
| 413 | No | |
| 429 | Yes | Rate limit exceeded |

---

## 3. GET /parts?q=

Search the catalogue with fuzzy matching. `q` is optional; `limit` defaults to 20 (1 to 200).

**Request**: `GET /api/v1/parts?q=bearing%206000&limit=5`

**Response 200** (with `q`)

```json
{
  "query": "bearing 6000",
  "items": [
    {
      "part_id": "P-001",
      "score": 0.91,
      "part": {
        "id": "P-001",
        "canonical_name": "Deep groove ball bearing 6000",
        "category": "bearing",
        "part_number": "6000",
        "aliases": ["bearing 6000", "DGBB 6000"],
        "spec": {"bore_mm": 10, "od_mm": 26, "width_mm": 8},
        "unit": "nos"
      },
      "reasons": ["alias match"]
    }
  ]
}
```

Without `q` (or with blank `q`), the response is `{"items": [...]}` with catalogue part records and no `query` key.

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | |
| 409 | No | |
| 413 | No | |
| 400 | Yes | `q` longer than 200 characters, `limit` outside 1 to 200, or `q` contains a phone number (`{"error": {"code": "validation_error", "fields": {"q": "personal identifiers ..."}}}`) |
| 429 | Yes | Rate limit exceeded |

---

## 4. POST /parts/match

Rank candidate catalogue parts for free text (for example a factory's rough description).

**Request**

```json
{"text": "DGBB 6000 bearing"}
```

**Response 200**

```json
{
  "text": "DGBB 6000 bearing",
  "normalized": "dgbb 6000 bearing",
  "candidates": [
    {
      "part_id": "P-001",
      "score": 0.94,
      "part": {"id": "P-001", "canonical_name": "Deep groove ball bearing 6000", "category": "bearing"},
      "reasons": ["alias match"]
    }
  ]
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | |
| 409 | No | |
| 413 | Yes | Body over 64 KB |
| 400 | Yes | `text` empty or longer than 300 characters, unknown field, or `text` contains a phone number |
| 429 | Yes | Rate limit exceeded |

---

## 5. GET /suppliers?cluster_id=

Suppliers in a cluster. Optional `lat` and `lng` add `distance_km` and sort nearest first.

**Request**: `GET /api/v1/suppliers?cluster_id=C-001&lat=18.75&lng=73.85`

**Response 200**

```json
{
  "items": [
    {
      "id": "S-001",
      "name": "Jyoti Spares Unit",
      "kind": "factory",
      "cluster_id": "C-001",
      "lat": 18.78188,
      "lng": 73.88415,
      "verified": true,
      "reliability_score": 0.72,
      "avg_dispatch_hours": 16,
      "contact_phone": "********01",
      "distance_km": 4.12
    }
  ]
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | Yes | `cluster_id` given but not found |
| 409 | No | |
| 413 | No | |
| 400 | Yes | `lat` outside -90 to 90, `lng` outside -180 to 180, `cluster_id` longer than 64 characters |
| 429 | Yes | Rate limit exceeded |

---

## 6. POST /stock

A supplier adds one stock listing. Returns 201 with the stored `StockItem`.

**Request**

```json
{
  "supplier_id": "S-001",
  "raw_name": "DGBB 6000 bearing",
  "qty_raw": "4",
  "unit_raw": "nos",
  "part_number_raw": "6000",
  "spec_raw": "10x26x8",
  "source": "app",
  "observed_at": "2026-12-18T09:30:00Z"
}
```

Only `supplier_id` and `raw_name` are required. `source` is one of `app`, `sheet`, `sms`, `photo`
(default `app`). `observed_at` must not be more than 5 minutes in the future.

**Response 201**

```json
{
  "id": "ST-3f9a1c0e7b2d",
  "supplier_id": "S-001",
  "raw_name": "DGBB 6000 bearing",
  "part_id": "P-001",
  "part_number_raw": "6000",
  "spec_raw": "10x26x8",
  "qty": 4,
  "qty_raw": "4",
  "unit_raw": "nos",
  "source": "app",
  "observed_at": "2026-12-18T09:30:00+00:00",
  "expires_at": "2026-12-25T09:30:00+00:00",
  "confidence": 0.94
}
```

`part_id` is `null` and `confidence` is below 0.8 when no part matches confidently. `expires_at` is
`observed_at` plus 7 days.

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | Yes | `supplier_id` does not exist |
| 409 | No | |
| 413 | Yes | Body over 64 KB |
| 400 | Yes | Missing `raw_name`, `qty_raw` over 50 characters, unknown field, bad `supplier_id` pattern, `source` not in enum, `observed_at` in the future or not ISO-8601, or a phone number in a text field |
| 429 | Yes | Rate limit exceeded |

`qty_raw` must be text or a number. A range such as `"5-6"` or a blank is stored with `qty: null`.

---

## 7. POST /stock/import

Upload a sheet of stock rows. Returns 200 with the ingest report. Accepts three content types:

- `text/csv` or `text/plain`: raw sheet in the body, `supplier_id` as a **query parameter**
  (`/api/v1/stock/import?supplier_id=S-001`). Source is recorded as `sheet`.
- `application/json`: body `{"supplier_id": "S-001", "text": "...", "source": "sheet"}`. `source` is `sheet` or `sms`.
- Anything else: 400.

**Required header**: `X-Consent: true` (see Consent above).

**Request** (CSV)

```http
POST /api/v1/stock/import?supplier_id=S-001 HTTP/1.1
Content-Type: text/csv
X-Consent: true

name,qty,unit
DGBB 6000,4,nos
Timing belt B-68,5,nos
```

**Response 200**

```json
{
  "supplier_id": "S-001",
  "source": "sheet",
  "stored": 2,
  "report": {
    "total": 2,
    "accepted": 2,
    "rejected": 0,
    "duplicates_merged": 0,
    "ranges_resolved": 0,
    "unit_conflicts": 0
  },
  "rejected": [],
  "rejected_total": 0
}
```

Rejected rows are listed in `rejected` (first 50) with `rejected_total` giving the full count.

After a successful import, requests for parts that just gained in-stock listings are re-examined, bounded to 50 requests per import. `open` and `no_match` requests are matched again and may move to `matched`. `matched` requests keep their status and receive offers only for stock they do not already have. The `reoffer` section of the report lists what changed.

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | Yes | Body is not valid JSON (JSON content type), sheet is not UTF-8, unsupported content type, or the sheet could not be parsed |
| 400 | Yes | `consent_required`: `X-Consent: true` header missing or not `true` (checked first; see Consent) |
| 404 | Yes | `supplier_id` does not exist |
| 409 | No | |
| 413 | Yes | Body over 64 KB (CSV and JSON); JSON `text` is also capped at 60,000 characters |
| 400 | Yes | `supplier_id` query missing or malformed (CSV), sheet empty, JSON fields invalid or unknown |
| 429 | Yes | Rate limit exceeded |

---

## 8. GET /requests?factory_id=&status=

List requests, newest first. Both filters are optional. Expired holds are released before the
list is read.

**Request**: `GET /api/v1/requests?factory_id=F-001&status=open`

**Response 200**

```json
{
  "items": [
    {
      "id": "R-7c1a9e0b2d4f5a68",
      "factory_id": "F-001",
      "part_query": "DGBB 6000",
      "part_id": null,
      "qty_needed": 2,
      "urgency": "line_down",
      "status": "open",
      "created_at": "2026-12-18T09:45:00+00:00",
      "updated_at": "2026-12-18T09:45:00+00:00",
      "idempotency_key": "req-demo-20261218-0001",
      "hold_expires_at": null,
      "assigned_supplier_id": null,
      "history": [
        {"at": "2026-12-18T09:45:00+00:00", "from": null, "to": "open", "actor": "factory:F-001", "note": "request created"}
      ]
    }
  ]
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | Unknown `factory_id` returns an empty list, not 404 |
| 409 | No | |
| 413 | No | |
| 400 | Yes | `status` not one of the ten request statuses |
| 429 | Yes | Rate limit exceeded |

---

## 9. POST /requests

A factory raises a request for a part. Returns 201 with the request after automatic matching: status `matched` when a catalogue part and an in-stock supplier are found, `no_match` otherwise. Matching runs in the same call, so the normal response is never `open`; `open` is returned only if matching is skipped after an internal error. Replays return 200 (see below).

**Required headers**:

- `X-Consent: true`. Without it the response is 400 with code `consent_required`, and no request is created. Consent is checked before the idempotency key.
- `Idempotency-Key` with 8 to 128 characters from `A-Z a-z 0-9 . _ : -`.

**Request**

```http
POST /api/v1/requests HTTP/1.1
Content-Type: application/json
Idempotency-Key: req-demo-20261218-0001
X-Consent: true

{
  "factory_id": "F-001",
  "part_query": "DGBB 6000",
  "qty_needed": 2,
  "urgency": "line_down"
}
```

`urgency` is one of `line_down`, `critical`, `planned`. `qty_needed` is 1 to 100,000.

**Idempotency-Key rule**

- Every `POST /requests` must send `Idempotency-Key`. A missing or malformed key returns 400.
- Retrying with the same key **and the same body** returns the original request with **200** (not 201), and no duplicate is created.
- Reusing a key with a **different** body returns 409. The key is not scoped per factory: it is matched across all requests, and the body includes `factory_id`, so a key used for another factory's request also returns 409.
- Clients should generate one key per user intent (for example a UUID per form submission) and reuse it only for retries of that same intent.

**Response 201**

```json
{
  "id": "R-7c1a9e0b2d4f5a68",
  "factory_id": "F-001",
  "part_query": "DGBB 6000",
  "part_id": null,
  "qty_needed": 2,
  "urgency": "line_down",
  "status": "open",
  "created_at": "2026-12-18T09:45:00+00:00",
  "updated_at": "2026-12-18T09:45:00+00:00",
  "idempotency_key": "req-demo-20261218-0001",
  "hold_expires_at": null,
  "assigned_supplier_id": null,
  "history": [
    {"at": "2026-12-18T09:45:00+00:00", "from": null, "to": "open", "actor": "factory:F-001", "note": "request created"}
  ]
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | Yes | `Idempotency-Key` header missing or not 8 to 128 allowed characters; body not valid JSON |
| 404 | Yes | `factory_id` does not exist |
| 409 | Yes | `Idempotency-Key` already used for a different request body |
| 413 | Yes | Body over 64 KB |
| 400 | Yes | Missing `part_query` (1 to 200 characters), `qty_needed` outside 1 to 100,000, `urgency` not in enum, bad `factory_id` pattern, unknown field, or phone number in `part_query` |
| 429 | Yes | Rate limit exceeded |

---

## 10. GET /requests/{id}

One request with its `history` and `offers`.

**Request**: `GET /api/v1/requests/R-7c1a9e0b2d4f5a68`

**Response 200**

```json
{
  "id": "R-7c1a9e0b2d4f5a68",
  "factory_id": "F-001",
  "part_query": "DGBB 6000",
  "part_id": "P-001",
  "qty_needed": 2,
  "urgency": "line_down",
  "status": "matched",
  "created_at": "2026-12-18T09:45:00+00:00",
  "updated_at": "2026-12-18T09:46:10+00:00",
  "idempotency_key": "req-demo-20261218-0001",
  "hold_expires_at": null,
  "assigned_supplier_id": null,
  "history": [
    {"at": "2026-12-18T09:45:00+00:00", "from": null, "to": "open", "actor": "factory:F-001", "note": "request created"},
    {"at": "2026-12-18T09:46:10+00:00", "from": "open", "to": "matched", "actor": "ops:demo-user", "note": "auto-match"}
  ],
  "offers": [
    {
      "id": "O-0a1b2c3d4e5f",
      "request_id": "R-7c1a9e0b2d4f5a68",
      "supplier_id": "S-001",
      "stock_item_id": "ST-3f9a1c0e7b2d",
      "qty": 4,
      "price_inr": 850,
      "eta_hours": 16,
      "distance_km": 4.12,
      "score": 0.87,
      "state": "offered"
    }
  ]
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | Yes | No request with this ID |
| 409 | No | |
| 413 | No | |
| 400 | No | Path parameter is not validated beyond being a string |
| 429 | Yes | Rate limit exceeded |

---

## 11. POST /requests/{id}/transition

Move a request along the state machine (contract section 3). Returns 200 with the updated request.
Every call appends to `history`.

**Request**

```json
{"to": "matched", "actor": "ops:demo-user", "note": "auto-match"}
```

`to` is one of the ten statuses. `actor` is 1 to 64 characters. `note` is optional, up to 500 characters.

Legal transitions (from `backend/src/models.py`):

| From | To |
|---|---|
| `open` | `matched`, `no_match`, `cancelled` |
| `matched` | `held`, `no_match`, `cancelled` |
| `no_match` | `open`, `cancelled` |
| `held` | `accepted`, `matched` (hold expired), `cancelled` |
| `accepted` | `dispatched`, `dispatch_failed`, `cancelled` |
| `dispatch_failed` | `matched`, `cancelled` |
| `dispatched` | `delivered`, `cancelled` |
| `delivered` | `closed` |
| `closed`, `cancelled` | none |

**Response 200**: the full request record (same shape as `GET /requests/{id}`) with the new status and an extra `history` entry.

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | Yes | No request with this ID |
| 409 | Yes | Illegal transition, for example `open` to `delivered`, or no eligible offer when moving to `held` |
| 413 | Yes | Body over 64 KB |
| 400 | Yes | `to` not in enum, `actor` empty or over 64 characters, `note` over 500 characters, unknown field |
| 429 | Yes | Rate limit exceeded |

---

## 12. GET /metrics/ops

Operations KPIs: totals, match rate, stale listings and downtime avoided, with a per-cluster breakdown.

**Request**: no body.

**Response 200** (trimmed)

```json
{
  "generated_at": "2026-12-18T10:00:00+00:00",
  "totals": {
    "requests": 500,
    "open": 42,
    "held": 7,
    "in_flight": 11,
    "delivered": 380,
    "no_match": 18,
    "by_status": {"open": 42, "delivered": 380}
  },
  "median_request_to_delivery_hours": 18.5,
  "match_rate": 0.912,
  "stale_listings": 9,
  "downtime_hours_avoided": 9120.0,
  "downtime_cost_avoided_inr": 2100000,
  "baseline_wait_hours": 72.0,
  "by_cluster": [
    {
      "cluster_id": "C-001",
      "cluster_name": "MIDC Chakan",
      "requests": 180,
      "open": 15,
      "held": 3,
      "delivered": 140,
      "downtime_hours_avoided": 4000.0,
      "downtime_cost_avoided_inr": 900000,
      "stale_listings": 4,
      "median_request_to_delivery_hours": 17.0
    }
  ]
}
```

`median_request_to_delivery_hours`, `match_rate` and per-cluster medians are `null` when there is no data.

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | |
| 409 | No | |
| 413 | No | |
| 429 | Yes | Rate limit exceeded |

---

## 13. GET /metrics/quality

Data quality: unmatched stock, duplicates, unit conflicts and stale listings.

**Request**: no body.

**Response 200** (trimmed)

```json
{
  "generated_at": "2026-12-18T10:00:00+00:00",
  "stock_total": 3000,
  "match_rate_stock": 0.87,
  "unmatched_stock": {"count": 390, "sample_ids": ["ST-0000000000a1"]},
  "duplicates": {"groups": 25, "extra_rows": 31, "sample": [["ST-0000000000a2", "ST-0000000000a3"]]},
  "unit_conflicts": {
    "count": 1,
    "sample": [{"stock_id": "ST-0000000000a4", "unit_raw": "pair", "part_unit": "nos"}]
  },
  "stale_listings": {"count": 9, "sample_ids": ["ST-0000000000a5"]}
}
```

**Errors**

| Code | Applies | Cause |
|---|---|---|
| 400 | No | |
| 404 | No | |
| 409 | No | |
| 413 | No | |
| 429 | Yes | Rate limit exceeded |

---

## Known differences

Checked against `docs/openapi.json` (generated from `backend/src/api.py`) and `CONTRACT.md`.

1. **Error envelope is hand-described.** The runtime returns `{"error": {code, message, fields}}` for every error. `docs/openapi.json` describes validation errors with an `ErrorEnvelope` component. `scripts/export_openapi.py` writes FastAPI's own output, so re-exporting restores FastAPI's `422 HTTPValidationError` until the export is customised.
2. **Only 200, 201 and 400 are declared.** Field validation errors are documented as 400 with the `ErrorEnvelope` schema. The schema omits 404, 409, 413 and 429 on every route, and omits the `X-Request-ID` and `Retry-After` headers. 413 and 429 are raised by the ASGI wrapper before FastAPI runs.
3. **`Idempotency-Key` is optional in the schema but required at runtime.** The header is declared `required: false`; the handler returns 400 when it is missing or malformed.
4. **Idempotent replay returns 200, not 201.** The schema only documents 201 for `POST /requests`.
5. **`POST /stock/import` has no request body in the schema.** It accepts `text/csv`, `text/plain` (with `supplier_id` as a query parameter) and `application/json`. The schema lists only the query parameter, and no content types.
6. **JSON import is not in the contract.** `CONTRACT.md` section 4 says "upload a CSV or text sheet". The JSON body form is an addition.
7. **Idempotency-Key scope.** The contract says the key identifies a request. The workflow stores idempotency per `(factory_id, key)`, but the API looks up the key across all requests and then rejects a different body with 409. Effective behaviour: globally unique per key.
8. **`excluded_supplier_ids` is an extra request field.** It appears in responses but is not listed in `CONTRACT.md` section 2. It holds suppliers removed after `dispatch_failed`.
9. **`GET /parts` response shape varies.** With `q` it returns candidate views (`part_id`, `score`, `part`, `reasons`) plus `query`. Without `q` it returns plain part records and no `query` key. The contract does not specify this.
10. **`GET /requests` with an unknown `factory_id`** returns an empty list, not 404. The contract does not say which is intended.
11. **`GET /requests/{id}` and transition paths are not validated.** The path parameter is any string, so a malformed ID returns 404 rather than 400.
12. **Stock `qty` rule.** Contract section 2 says `qty` is an int or null. The API stores only plain digit strings up to 9 digits. Ranges (`"5-6"`) and words become `null`, and the sheet importer resolves ranges separately.
