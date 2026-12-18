# SpareSetu

**When a factory line stops because of one small part (a bearing, a belt, a sensor, a valve), the same part is often sitting unused in a shop a few kilometres away. SpareSetu finds it fast and cuts the downtime.**

SpareSetu is a request-to-stock matching service for small and medium manufacturers, with a web front end for three groups:

- **Factory (maintenance and procurement):** search the part catalogue, raise a request with urgency (`line_down`, `critical`, `planned`), and track it through matching, hold, dispatch and delivery.
- **Supplier and dealer:** list stock (by form, CSV or text sheet import), see which requests are offered to them, and confirm or remove listings.
- **Operator (ops):** dashboard with KPIs, request-to-delivery time, data-quality checks, and a cluster map.

It is a working prototype. It runs locally end to end, and its data is **synthetic**. See [Known limits](#known-limits) before relying on any number it shows.

---

## The problem

- A line-down event costs a factory real money per hour. Its maintenance team often cannot find the exact spare in time.
- The spare exists nearby, at other factories, dealers and repair shops, but nobody knows it is there. Stock lives in paper ledgers, spreadsheets and phone messages.
- Stock data is messy: abbreviations, Hindi and Marathi names, unit mix-ups, quantity ranges such as `5-6`, blanks, duplicates, stale rows, and OCR-style digit errors.

SpareSetu addresses this with:

1. **A part matcher** that normalises names and aliases (English, Hindi, Marathi) and scores candidates against the catalogue.
2. **Tolerant ingest** of stock sheets, with a per-import data-quality report (accepted, rejected, duplicates merged, ranges resolved, unit conflicts).
3. **A request state machine** with an audit trail, holds that expire, reassignment after a failed dispatch, and idempotent request creation.
4. **Supplier ranking** by distance, expected ETA, reliability and urgency (library code, see limits).
5. **Privacy by default:** phone numbers are masked in every response, Aadhaar, PAN and bank-account numbers are rejected on input, and the API has a body-size limit, a per-IP rate limit and strict unknown-field rejection.

---

## Repository layout

| Path | What it is |
|---|---|
| `backend/src/api.py` | FastAPI app, all `/api/v1` routes, validation, error envelope, consent gate |
| `backend/src/server.py` | Local dev server: API plus the static `web/` site on one port |
| `backend/src/matcher.py`, `ingest.py`, `workflow.py`, `ranking.py`, `dispatch.py` | Matching, stock ingest, request state machine, supplier ranking, offers |
| `backend/src/security.py` | Phone masking, PII redaction, consent check, rate limiter |
| `backend/src/store.py`, `dynamo_store.py` | Storage: JSON files (default) or DynamoDB (`STORE_BACKEND=dynamo`) |
| `backend/src/lambda_handler.py` | AWS Lambda entry points (API and SQS stock-import consumer) |
| `backend/src/features/` | Extra routers (forecast, anomaly, auction, trust, and others) |
| `web/` | Static front end: landing, factory, supplier and ops pages (vanilla HTML, CSS and JS, no CDN) |
| `data/synthetic/` | Generated synthetic world, stock, requests, offers, edge cases |
| `data/real/` | Public datasets (not spare-parts inventories); see `data/real/MANIFEST.md`. Git-ignored |
| `scripts/` | `generate_synthetic.py`, `validate_data.py`, `export_openapi.py`, `deploy.sh` |
| `infra/` | AWS SAM template and `samconfig.toml` |
| `tests/` | pytest suite (API, matcher, ingest, workflow, ranking, security, e2e, a11y, load) |
| `docs/` | `API.md`, `openapi.json`, `COVERAGE.md`, `RUNBOOK.md`, `RELEASE_CHECK.md`, `A11Y_REPORT.md` |
| `CONTRACT.md` | Shared contract: layout, data model, API rules, security and privacy rules |

---

## Requirements

- Python 3.12 (the dependencies were verified on 3.12).
- Nothing else for local use. No database, no cloud account, no internet access at run time.

Install:

```bash
python -m venv .venv
source .venv/bin/activate          # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r backend/requirements-dev.txt   # runtime plus test tools
```

`backend/requirements.txt` is the runtime set only (FastAPI, Starlette, Pydantic, Uvicorn, Mangum for Lambda).

---

## Run the API and the web

Run everything from the **project root** (the folder that contains this README):

```bash
python -m backend.src.server
```

This starts one server on `http://127.0.0.1:8000`:

- `http://127.0.0.1:8000/` serves the landing page and the `web/` site (factory, supplier, ops and map pages).
- `http://127.0.0.1:8000/api/v1/health` is the health check.
- `http://127.0.0.1:8000/api/v1/docs` is the interactive API documentation.

Set `SPARESETU_PORT` to use another port. The pages call the same origin, so no CORS or base-URL setting is needed.

If the API is down, the pages fall back to the bundled `web/data/*.json` snapshot and show an offline banner. Serve `web/` over HTTP (the server above does this); ES modules do not load from `file://`.

### Try the consent gate and a request

Creating a request or importing stock needs the header `X-Consent: true`. Without it the API answers `400` with code `consent_required`.

```bash
curl -sS -X POST http://127.0.0.1:8000/api/v1/requests \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: readme-demo-0001" \
  -H "X-Consent: true" \
  -d '{"factory_id":"F-001","part_query":"bearing 6205","qty_needed":2,"urgency":"line_down"}'
```

Use real IDs from `GET /api/v1/factories` and `GET /api/v1/parts`. See [`docs/API.md`](docs/API.md) for every route, error code and example, and [`docs/openapi.json`](docs/openapi.json) for the machine-readable schema.

---

## Run the tests

```bash
python -m pytest tests -q -p no:cacheprovider          # full suite
python -m pytest tests/test_api.py tests/security -q   # API and security only
python -m pytest tests/release -q                      # release checks (feature routers, pages, data)
```

The tests use a temporary runtime directory. They never write to `data/runtime/`.

Full-suite status is not claimed as green here. The last review in [`docs/COVERAGE.md`](docs/COVERAGE.md) recorded failures in the edge-case, telemetry, accessibility and load tests. Re-run the suite before you rely on any row of that matrix.

---

## Synthetic data

All demo data is generated, not collected. The generator is deterministic (seed 42):

```bash
python scripts/generate_synthetic.py     # writes data/synthetic/* and web/data/*
python scripts/validate_data.py          # checks references, ids, enums, phone masking, dates
```

What it produces:

- 3 clusters (MIDC Chakan Pune, MIDC Bhosari Pune, MIHAN Nagpur), factories, suppliers and a 200-part catalogue.
- Messy stock rows: abbreviations, Hindi and Marathi names, typos, unit mix-ups, ranges (`5-6`), blank quantities, duplicates, stale listings, wrong bore sizes, counterfeit-flagged suppliers, paper-ledger style rows, and about 2 percent OCR-style digit errors. Expected matches are in `stock_truth.json`.
- Requests with expected part and outcome, and `edge_cases.json`: labelled tricky cases that the tests run one by one.
- Phone numbers in `web/data/` are masked. The full numbers in `data/synthetic/world.json` are for tests only.

`validate_data.py` writes `data/quality_report.json` as a side effect.

---

## Deploy to AWS

`scripts/deploy.sh` validates, builds and deploys the SAM stack in `infra/template.yaml` to region `ap-south-1`, using the stages in `infra/samconfig.toml` (`dev` or `prod`):

```bash
ALERT_EMAIL=<alerts-address> scripts/deploy.sh dev     # or: prod
```

**Requirements**

- Bash (on Windows, run it from Git Bash or WSL).
- AWS CLI and AWS SAM CLI on `PATH`, plus `python`.
- AWS credentials for the target account, from the environment or a named profile. The script does not store them.
- `ALERT_EMAIL` set in the shell for the run. It is an address for CloudWatch alarm and budget alerts. The script rejects a malformed value and never prints or writes it. AWS sends a confirmation email to this address; alerts stay off until it is confirmed.

The script runs `sam validate --lint`, `sam build` and `sam deploy`, then lists the stack outputs. `prod` asks for a change-set confirmation. Step-by-step operations, rollback and DLQ handling are in [`docs/RUNBOOK.md`](docs/RUNBOOK.md).

Deploying creates resources that cost money (DynamoDB, Lambda, API Gateway, SQS, CloudWatch). Destroy the stack when you are done.

---

## Known limits

From [`docs/COVERAGE.md`](docs/COVERAGE.md) and the current code. The coverage matrix is a code-reading review and may be out of date.

**Product flow**

- The live flow is not proven end to end on real data. Pages fall back to bundled JSON when the API is down.
- Requests find stock only through the matcher and the import path. Supplier ranking (`ranking.py`) is not yet wired into every live flow, so distance, ETA and urgency weights are only partly used.
- No login. `actor` on transitions is free text.
- No notifications: no SMS, email or push reaches a supplier when a request is raised.
- SMS intake (`parse_sms`) and photo or OCR intake are not exposed as routes. `photo` is accepted as a source label only.
- Supplier portal reads and writes are partial. Listing, confirm and delete routes exist; incoming-request and price or ETA entry do not.

**Consent and privacy**

- The consent gate covers `POST /api/v1/requests` and `POST /api/v1/stock/import` only (header `X-Consent: true`). It is an explicit confirmation by the sender, not a verified signature.
- It is not applied to `POST /factories` or `POST /suppliers`, and not to the SQS stock-import consumer in `lambda_handler.py`. CONTRACT.md section 7 asks for consent before a factory profile is created; that is still open.
- Phone numbers are masked, but the stored records and synthetic data still contain test phone numbers in `world.json`.

**Data and numbers**

- All data is synthetic, plus public datasets that are not spare-parts inventories. Nothing has been tested against real factory records.
- The categorisation of requests into part categories is weak (most requests fall into `other`).
- Several data-quality checks show "no feed" because there is no live stock data behind them.
- The downtime cost and hours "avoided" use an assumed baseline (`BASELINE_WAIT_HOURS = 72`), not a measured one.
- Request-to-delivery times and the ops KPIs have no value-level tests.

**Cloud**

- The DynamoDB store, the Lambda handlers and the SAM template have no automated tests here and have not been deployed as part of this README.

---

## Documentation

- [`CONTRACT.md`](CONTRACT.md): shared contract for layout, data model, API and security.
- [`docs/API.md`](docs/API.md): every route, error code and consent rule.
- [`docs/openapi.json`](docs/openapi.json): OpenAPI schema (regenerate with `python scripts/export_openapi.py`).
- [`docs/COVERAGE.md`](docs/COVERAGE.md): problem-statement coverage matrix and top gaps.
- [`docs/RUNBOOK.md`](docs/RUNBOOK.md): deploy, rollback and queue operations.
- [`docs/RELEASE_CHECK.md`](docs/RELEASE_CHECK.md) and [`docs/A11Y_REPORT.md`](docs/A11Y_REPORT.md): release and accessibility checks.
