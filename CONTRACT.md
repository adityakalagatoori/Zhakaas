# SpareSetu: shared contract (every agent reads this first)

Problem: a factory line stops because of one small part (bearing, belt, sensor, valve).
The same part often sits unused nearby. SpareSetu finds it fast and cuts downtime.

Style reference: `C:\Users\adity\Desktop\aws-iitb\sarkari-saathi` (serverless AWS, SAM template,
static HTML/CSS, black-and-green theme in `web/theme.css`). Follow its structure and tone.

## 1. Layout and file ownership

Each agent writes ONLY the files it owns. Never edit another agent's file. If you need a change
there, say so in your final report.

| Path | Owner | Purpose |
|---|---|---|
| `CONTRACT.md` | lead | this file |
| `backend/src/models.py` | P1 | domain models, enums, validators |
| `backend/src/synth.py` + `scripts/generate_synthetic.py` | P2 | synthetic world generator |
| `data/synthetic/*.json` | P2 | generated output (world, stock, requests) |
| `backend/src/matcher.py` | P3 | part-name normalization, aliases, spec compatibility, match scoring |
| `backend/src/workflow.py` | P4 | request state machine, holds, expiry, reassignment, idempotency |
| `backend/src/ranking.py` | P5 | haversine distance, ETA, priority by downtime cost, supplier ranking |
| `backend/src/api.py` + `backend/src/server.py` | P6 | FastAPI app and routes (local dev server, port 8000) |
| `backend/src/store.py` | P7 | repository interface, in-memory and JSON-file implementations |
| `backend/src/dynamo_store.py` | P7 | DynamoDB implementation of the same interface |
| `backend/src/ingest.py` | P8 | messy stock sheet and SMS ingestion, data quality report |
| `infra/template.yaml`, `infra/samconfig.toml` | P9 | AWS SAM template |
| `backend/src/lambda_handler.py` | P9 | Lambda entry point wrapping `api.py` |
| `backend/src/security.py` | P10 | input validation, PII rejection, rate limit, log redaction, consent |
| `backend/requirements.txt`, `backend/requirements-dev.txt` | P6 | dependencies |
| `web/theme.css` | D1 | design tokens and components (black and green) |
| `web/icons/parts.svg` (sprite) | D7 | physical spare-part illustrations, one `<symbol>` per part |
| `web/index.html`, `web/js/shell.js`, `web/js/router.js`, `web/css/shell.css` | D2 | app shell, navigation |
| `web/factory.html`, `web/js/factory.js` | D3 | factory portal |
| `web/supplier.html`, `web/js/supplier.js` | D4 | supplier and dealer portal |
| `web/ops.html`, `web/js/ops.js`, `web/js/charts.js` | D5 | ops dashboard (hand-written SVG charts, no CDN) |
| `web/landing.html`, `web/js/map.js` | D6 | landing page and cluster map |
| `web/js/api.js`, `web/data/` | D2 | shared API client with offline fallback to `web/data/*.json` |
| `tests/` | T1 | pytest suite covering edge cases |
| `README.md` | lead | run instructions |

## 2. Domain model (P1 implements exactly this)

All timestamps are ISO-8601 UTC strings. IDs are prefixed strings (`F-`, `S-`, `P-`, `R-`, `H-`).

- **Cluster**: `id`, `name` (e.g. "MIDC Chakan", "MIHAN Nagpur"), `city`, `lat`, `lng`
- **Factory** (buyer, needs parts): `id`, `name`, `cluster_id`, `lat`, `lng`, `nic_code`, `contact_phone` (masked in API), `downtime_cost_per_hour_inr`
- **Supplier** (has stock; factory, dealer, or repair shop): `id`, `name`, `kind` in {`factory`,`dealer`,`repair_shop`}, `cluster_id`, `lat`, `lng`, `verified` (bool), `reliability_score` (0 to 1), `avg_dispatch_hours`
- **Part** (canonical catalogue item): `id`, `canonical_name`, `category` in {`bearing`,`belt`,`sensor`,`valve`,`motor`,`gearbox`,`seal`,`other`}, `part_number`, `aliases` (list of strings, incl. Hindi and Marathi names), `spec` (dict, e.g. `{"bore_mm": 25, "od_mm": 52, "width_mm": 15}`), `unit` in {`nos`,`pcs`,`pair`,`set`,`m`,`kg`}
- **StockItem** (a supplier's listing): `id`, `supplier_id`, `raw_name` (text as entered), `part_id` (nullable until matched), `part_number_raw`, `spec_raw`, `qty` (int, or null if unknown), `qty_raw` (original text), `unit_raw`, `source` in {`app`,`sheet`,`sms`,`photo`}, `observed_at`, `expires_at`, `confidence` (0 to 1)
- **Request** (factory asks for a part): `id`, `factory_id`, `part_query` (text), `part_id` (nullable), `qty_needed`, `urgency` in {`line_down`,`critical`,`planned`}, `status` (see section 3), `created_at`, `updated_at`, `idempotency_key`, `hold_expires_at`, `assigned_supplier_id`, `history` (list of `{at, from, to, actor, note}`)
- **Offer** (a supplier's answer to a request): `id`, `request_id`, `supplier_id`, `stock_item_id`, `qty`, `price_inr`, `eta_hours`, `distance_km`, `score`, `state` in {`offered`,`held`,`accepted`,`rejected`,`expired`,`delivered`}

## 3. Request state machine (P4 implements exactly this)

`open` -> `matched` -> `held` -> `accepted` -> `dispatched` -> `delivered` -> `closed`

Side paths: any open state -> `no_match` (no supplier within radius) -> `open` when new stock appears.
`held` expires after `hold_expires_at` and returns to `matched` (next supplier offered).
`dispatch_failed` (supplier cannot deliver) -> `matched` with the failed supplier excluded.
`cancelled` from any state before `delivered`.
Every transition appends to `history`. Illegal transitions raise `IllegalTransition`.
Repeated calls with the same `idempotency_key` return the original request, never a duplicate.

## 4. API (P6 implements; D2 `api.js` calls these; P9 deploys them under the same paths)

Base path `/api/v1`. JSON in and out. Errors: `{"error": {"code": "...", "message": "...", "fields": {...}}}`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | liveness |
| GET | `/clusters` | list clusters |
| GET | `/parts?q=` | search catalogue with fuzzy matching |
| POST | `/parts/match` | body `{"text": "..."}` -> ranked candidate parts with scores |
| GET | `/suppliers?cluster_id=` | suppliers in a cluster (phone masked) |
| POST | `/stock` | supplier adds stock (`raw_name`, `qty_raw`, `source`) |
| POST | `/stock/import` | upload a CSV or text sheet, returns ingest report |
| GET | `/requests?factory_id=&status=` | list requests |
| POST | `/requests` | factory raises a request (header `Idempotency-Key`) |
| GET | `/requests/{id}` | request with history and offers |
| POST | `/requests/{id}/transition` | body `{"to": "...", "actor": "...", "note": "..."}` |
| GET | `/metrics/ops` | KPIs: open, held, delivered, median request-to-delivery hours, match rate, stale listing count, downtime hours avoided, by cluster |
| GET | `/metrics/quality` | data quality: unmatched stock, duplicates, unit conflicts, stale listings |

All responses for suppliers and factories hide full phone numbers (show last 2 digits only).

## 5. Storage (P7)

Interface `Store` with methods: `get`, `put`, `list`, `query(collection, **filters)`, `transact(fn)`.
Collections: `clusters`, `factories`, `suppliers`, `parts`, `stock`, `requests`, `offers`, `idempotency`, `audit`.
Local default: JSON files under `data/runtime/`. AWS: DynamoDB single table `sparesetu` with PK/SK pattern
`{collection}#{id}`. Selected by env `STORE_BACKEND` = `json` (default) or `dynamo`.

## 6. Synthetic data (P2)

Generate a deterministic world with seed 42 under `data/synthetic/`:
- 3 clusters (MIDC Chakan Pune, MIDC Bhosari Pune, MIHAN Nagpur), 40 factories, 25 suppliers, 200 parts, 3000 stock rows.
- Messy inputs: abbreviations, Hindi and Marathi names, typos, unit mixups, ranges ("5-6"), blank qty, duplicates, stale listings, wrong bore sizes, counterfeit-flagged suppliers, paper-ledger style rows, 2 percent OCR-style digit errors.
- 500 requests with timestamps, outcomes and expected correct matches (for tests).
- Also writes `data/synthetic/edge_cases.json`: a labelled list of tricky cases with expected outcomes.

## 7. Security and privacy (P10)

No Aadhaar, PAN, bank account, or full phone numbers accepted or returned. Reject unknown fields.
Max body 64 KB. Rate limit per client IP. Logs redact phone numbers. Consent flag required to create a factory profile.

## 8. Design (D1 to D7)

Theme: black background, green accent (`#3ddc84`), amber for warnings (`#ffb020`), red for danger (`#ff7a7a`).
Dark surfaces `#0f150f`, borders `#24352a`, text `#f1f5f1`, muted `#a9b8a9`. Copy `:root` tokens from `theme.css`.
Typography: system UI stack with Devanagari fallback. Works at 360px width, 16px gutters, no horizontal scroll.
No external CDN. No frameworks: vanilla HTML, CSS, and JS (ES modules).
Every page works with the API down, by falling back to `web/data/*.json` generated from `data/synthetic/`.
Navigation (D2): Home (landing), Factory, Supplier, Ops, Map. Active link highlighted. Keyboard accessible.

## 9. Test rules (T1)

pytest in `tests/`. Must cover: matching (aliases, Hindi, typos, spec mismatch), state machine (every legal and illegal transition, expiry), idempotency, ranking, ingest (bad rows, ranges, blanks), API errors (400, 404, 409, 413), PII masking, and the edge cases in `edge_cases.json`. Run with `python -m pytest tests -q`.

## 10. Definition of done for each agent

- Your files exist and import cleanly (`python -c "import ..."`).
- Your part of the contract is implemented exactly as named above.
- Your report lists: files written, what works, what is stubbed, and any contract question.
