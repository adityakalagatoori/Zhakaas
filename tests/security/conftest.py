"""Fixtures for the security suite (CONTRACT.md section 7).

Everything writes to a pytest tmp directory: SPARESETU_RUNTIME_DIR is pointed there and
STORE_BACKEND is forced to json, so the repo's data/runtime is never touched.
"""

from __future__ import annotations

from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from _sec import CLUSTER_ID, FACTORY_ID, FAKE_MOBILE, FAKE_MOBILE_INTL, PART_ID, SUPPLIER_ID
from backend.src import api, security
from backend.src import store as store_mod
from backend.src.store import JsonStore


@pytest.fixture
def sec_runtime(tmp_path, monkeypatch) -> Iterator[Path]:
    """Temp runtime dir. The feature routers use the process store singleton, so it is pointed
    at the same root as sec_store (runtime/store) and reset before and after each test."""
    runtime = tmp_path / "runtime"
    runtime.mkdir()
    monkeypatch.setenv("STORE_BACKEND", "json")
    monkeypatch.setenv("SPARESETU_RUNTIME_DIR", str(runtime / "store"))
    store_mod.reset_store()
    yield runtime
    store_mod.reset_store()


@pytest.fixture
def sec_store(sec_runtime) -> JsonStore:
    store = JsonStore(sec_runtime / "store")
    store.put("clusters", {
        "id": CLUSTER_ID, "name": "MIDC Security Test", "city": "Pune", "lat": 18.76, "lng": 73.86,
    })
    # contact_phone is seeded in its stored form (security.mask_phone), as the API writes it.
    store.put("factories", {
        "id": FACTORY_ID, "name": "Security Test Factory", "cluster_id": CLUSTER_ID,
        "lat": 18.74, "lng": 73.85, "nic_code": "29100",
        "contact_phone": security.mask_phone(FAKE_MOBILE_INTL), "downtime_cost_per_hour_inr": 5000.0,
    })
    store.put("suppliers", {
        "id": SUPPLIER_ID, "name": "Security Test Dealer", "kind": "dealer",
        "cluster_id": CLUSTER_ID, "lat": 18.75, "lng": 73.86, "verified": True,
        "reliability_score": 0.9, "avg_dispatch_hours": 4.0,
        "contact_phone": security.mask_phone(FAKE_MOBILE),
    })
    store.put("parts", {
        "id": PART_ID, "canonical_name": "Deep groove ball bearing 6205-2RS",
        "category": "bearing", "part_number": "6205-2RS",
        "aliases": ["bearing 6205", "6205 bearing", "बेयरिंग 6205"],
        "spec": {"bore_mm": 25, "od_mm": 52, "width_mm": 15}, "unit": "nos",
    })
    return store


@pytest.fixture
def sec_app(sec_store):
    return api.create_app(sec_store, limiter=security.RateLimiter(max_per_minute=100_000))


@pytest.fixture
def sec_client(sec_app):
    with TestClient(sec_app, raise_server_exceptions=False) as client:
        yield client
