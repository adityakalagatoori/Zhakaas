"""Live end-to-end flow against a real uvicorn server, spoken to over HTTP only.

A subprocess runs `uvicorn backend.src.api:app` on a free localhost port with
STORE_BACKEND=json and SPARESETU_RUNTIME_DIR pointing at a pytest tmp_path. The test talks to it
with urllib and asserts the status codes and fields documented in docs/API.md.

Setup note: the API has no route that creates clusters or catalogue parts, so the fixture writes
those two documents straight into the JSON store layout (<root>/<collection>/<id>.json) before the
server starts. Everything else (factory, supplier, stock, requests, transitions) goes over HTTP.
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
API = "/api/v1"
CLUSTER_ID = "C-001"
FACTORY_ID = "F-901"
SUPPLIER_A = "S-A01"  # stocks the part before the request is raised
SUPPLIER_B = "S-B02"  # posts stock during the flow and should trigger a re-offer
IDEM_KEY = "e2e-live-20261218-0001"


# --------------------------------------------------------------------------- helpers

def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _call(base: str, method: str, path: str, body=None, headers=None, raw: bytes | None = None):
    """Return (status, parsed_json_or_text, response_headers). Never raises on HTTP errors."""
    hdrs = dict(headers or {})
    data = raw
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(base + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            status, payload, rheaders = resp.status, resp.read(), resp.headers
    except urllib.error.HTTPError as exc:
        status, payload, rheaders = exc.code, exc.read(), exc.headers
    text = payload.decode("utf-8")
    try:
        parsed = json.loads(text) if text else None
    except json.JSONDecodeError:
        parsed = text
    return status, parsed, rheaders


def _write_seed_doc(root: Path, collection: str, doc: dict) -> None:
    directory = root / collection
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{doc['id']}.json").write_text(
        json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")


# --------------------------------------------------------------------------- fixtures

@pytest.fixture(scope="module")
def live_server(tmp_path_factory):
    runtime = tmp_path_factory.mktemp("runtime")
    _write_seed_doc(runtime, "clusters", {
        "id": CLUSTER_ID, "name": "MIDC Chakan", "city": "Pune", "lat": 18.76, "lng": 73.86,
    })
    _write_seed_doc(runtime, "parts", {
        "id": "P-001", "canonical_name": "Deep groove ball bearing 6000", "category": "bearing",
        "part_number": "6000", "aliases": ["bearing 6000", "DGBB 6000"],
        "spec": {"bore_mm": 10, "od_mm": 26, "width_mm": 8}, "unit": "nos",
    })

    port = _free_port()
    env = dict(os.environ)
    env["STORE_BACKEND"] = "json"
    env["SPARESETU_RUNTIME_DIR"] = str(runtime)
    log_path = runtime.parent / f"uvicorn-{port}.log"
    log = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "backend.src.api:app",
         "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
        cwd=str(PROJECT_ROOT), env=env, stdout=log, stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        deadline = time.time() + 30
        while True:
            if proc.poll() is not None:
                pytest.fail(f"uvicorn exited early; see {log_path}")
            try:
                status, _, _ = _call(base, "GET", f"{API}/health")
                if status == 200:
                    break
            except OSError:
                pass
            if time.time() > deadline:
                pytest.fail(f"uvicorn did not become healthy; see {log_path}")
            time.sleep(0.2)
        yield base
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()


# --------------------------------------------------------------------------- the flow

def test_live_flow(live_server):
    base = live_server

    # Setup over HTTP: a factory and a supplier that already holds stock for the part.
    status, body, _ = _call(base, "POST", f"{API}/factories", {
        "id": FACTORY_ID, "name": "Buyer Alpha Auto", "cluster_id": CLUSTER_ID,
        "lat": 18.74, "lng": 73.85, "nic_code": "29100", "downtime_cost_per_hour_inr": 50000.0,
    })
    assert status == 201, body
    assert body["id"] == FACTORY_ID

    for sid, name, lat, lng in ((SUPPLIER_A, "Chakan Bearing Dealer", 18.78, 73.88),
                                (SUPPLIER_B, "Pune Repair Works", 18.80, 73.90)):
        status, body, _ = _call(base, "POST", f"{API}/suppliers", {
            "id": sid, "name": name, "kind": "dealer", "cluster_id": CLUSTER_ID,
            "lat": lat, "lng": lng, "verified": True, "reliability_score": 0.8,
            "avg_dispatch_hours": 12,
        })
        assert status == 201, body

    status, body, _ = _call(base, "POST", f"{API}/stock/import?supplier_id={SUPPLIER_A}",
                            raw=b"name,qty,unit\nDeep groove ball bearing 6000,2,nos\n",
                            headers={"Content-Type": "text/csv", "X-Consent": "true"})
    assert status == 200, body
    assert body["stored"] == 1

    # (1) Factory raises a request for a real catalogue part, query taken from GET /parts.
    status, catalogue, _ = _call(base, "GET", f"{API}/parts")
    assert status == 200, catalogue
    part = catalogue["items"][0]
    query = part["canonical_name"]

    req_body = {"factory_id": FACTORY_ID, "part_query": query, "qty_needed": 2,
                "urgency": "line_down"}
    idem = {"Idempotency-Key": IDEM_KEY, "X-Consent": "true"}
    status, created, _ = _call(base, "POST", f"{API}/requests", req_body, headers=idem)
    assert status == 201, created
    request_id = created["id"]
    assert request_id.startswith("R-") and len(request_id) == 18
    assert created["status"] == "matched", (
        f"expected matched for a known part with stock; got {created['status']!r}")

    # (2) GET shows the offers.
    status, detail, _ = _call(base, "GET", f"{API}/requests/{request_id}")
    assert status == 200, detail
    assert detail["status"] == "matched"
    assert detail["part_id"] == part["id"]
    assert len(detail["offers"]) >= 1, "matched request must have at least one offer"
    offer = detail["offers"][0]
    assert offer["request_id"] == request_id
    assert offer["supplier_id"] == SUPPLIER_A
    assert offer["state"] == "offered"
    offers_before = len(detail["offers"])

    # (3) Supplier B posts stock for the same part; the open request is re-offered.
    status, imported, _ = _call(base, "POST", f"{API}/stock/import?supplier_id={SUPPLIER_B}",
                                raw=b"name,qty,unit\nDeep groove ball bearing 6000,5,nos\n",
                                headers={"Content-Type": "text/csv", "X-Consent": "true"})
    assert status == 200, imported
    assert imported["supplier_id"] == SUPPLIER_B
    assert imported["source"] == "sheet"
    assert imported["stored"] == 1
    assert imported["report"]["accepted"] == 1

    status, detail, _ = _call(base, "GET", f"{API}/requests/{request_id}")
    assert status == 200, detail
    assert len(detail["offers"]) > offers_before, "stock import did not re-offer the request"
    assert SUPPLIER_B in {o["supplier_id"] for o in detail["offers"]}

    # (4) Walk the happy path. Each transition returns 200 and the new status.
    for to in ("held", "accepted", "dispatched", "delivered", "closed"):
        status, body, _ = _call(base, "POST", f"{API}/requests/{request_id}/transition",
                                {"to": to, "actor": "ops:e2e", "note": f"e2e -> {to}"})
        assert status == 200, f"transition to {to}: {body}"
        assert body["status"] == to, f"transition to {to} returned status {body['status']!r}"
        assert body["history"][-1]["to"] == to

    # (5) Illegal transition from closed: 409 with the documented error code.
    status, body, _ = _call(base, "POST", f"{API}/requests/{request_id}/transition",
                            {"to": "delivered", "actor": "ops:e2e"})
    assert status == 409, body
    assert body["error"]["code"] == "conflict", body

    # (6) Same Idempotency-Key and same body returns the original request, with 200 not 201.
    status, replay, _ = _call(base, "POST", f"{API}/requests", req_body, headers=idem)
    assert status == 200, replay
    assert replay["id"] == request_id

    # (7) Ops metrics: non-empty funnel (totals.by_status) that counts this request.
    status, metrics, _ = _call(base, "GET", f"{API}/metrics/ops")
    assert status == 200, metrics
    totals = metrics["totals"]
    assert totals["requests"] >= 1
    assert totals["by_status"], "funnel (totals.by_status) is empty"
    assert totals["by_status"].get("closed", 0) >= 1
