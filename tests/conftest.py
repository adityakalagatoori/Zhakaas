"""Shared pytest setup for SpareSetu.

Test rules (CONTRACT.md section 9): tests never touch data/runtime. The JSON store is
pointed at a fresh temp directory before any backend module is imported.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Must be set before backend.src.store is imported anywhere.
os.environ["STORE_BACKEND"] = "json"
_RUNTIME_TMP = tempfile.mkdtemp(prefix="sparesetu-tests-")
os.environ["SPARESETU_RUNTIME_DIR"] = _RUNTIME_TMP

import pytest  # noqa: E402

SYNTH = ROOT / "data" / "synthetic"
NOW = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)


def load_json(name: str):
    with open(SYNTH / name, encoding="utf-8") as fh:
        return json.load(fh)


@pytest.fixture(scope="session")
def world() -> dict:
    return load_json("world.json")


@pytest.fixture(scope="session")
def catalogue(world) -> list:
    return world["parts"]


@pytest.fixture(scope="session")
def edge_cases() -> list:
    return load_json("edge_cases.json")


@pytest.fixture
def now() -> datetime:
    return NOW


@pytest.fixture
def runtime_dir(tmp_path, monkeypatch) -> Path:
    """Per-test runtime directory; keeps JsonStore writes out of data/runtime."""
    monkeypatch.setenv("STORE_BACKEND", "json")
    monkeypatch.setenv("SPARESETU_RUNTIME_DIR", str(tmp_path))
    return tmp_path


@pytest.fixture
def mem_store():
    from backend.src.store import InMemoryStore

    return InMemoryStore()


@pytest.fixture
def seeded_mem_store(mem_store):
    """InMemoryStore with one cluster, two factories and two suppliers (created via store.create)."""
    mem_store.create("clusters", {
        "id": "C-001", "name": "MIDC Test", "city": "Pune", "lat": 18.76, "lng": 73.86,
    })
    mem_store.create("factories", {
        "id": "F-001", "name": "Buyer One", "cluster_id": "C-001", "lat": 18.74, "lng": 73.85,
        "nic_code": "29100", "downtime_cost_per_hour_inr": 1000.0,
    })
    mem_store.create("factories", {
        "id": "F-002", "name": "Buyer Two", "cluster_id": "C-001", "lat": 18.75, "lng": 73.86,
        "nic_code": "29100", "downtime_cost_per_hour_inr": 1000.0,
    })
    mem_store.create("suppliers", {
        "id": "S-001", "name": "Supplier One", "kind": "dealer", "cluster_id": "C-001",
        "lat": 18.78, "lng": 73.88, "verified": True, "reliability_score": 0.7,
        "avg_dispatch_hours": 4, "counterfeit_flagged": False,
    })
    mem_store.create("suppliers", {
        "id": "S-002", "name": "Supplier Two", "kind": "repair_shop", "cluster_id": "C-001",
        "lat": 18.80, "lng": 73.90, "verified": True, "reliability_score": 0.6,
        "avg_dispatch_hours": 6, "counterfeit_flagged": False,
    })
    return mem_store


_TEMPLATE: dict = {}


def _seeded_template(world) -> Path:
    """Write the seed documents once per session as plain JSON files (same layout as JsonStore).

    Each test then copies this directory, which keeps per-test stores isolated and fast.
    """
    if "dir" not in _TEMPLATE:
        base = Path(tempfile.mkdtemp(prefix="sparesetu-template-")) / "seed"
        for collection in ("clusters", "factories", "suppliers", "parts"):
            directory = base / collection
            directory.mkdir(parents=True, exist_ok=True)
            for doc in world[collection]:
                (directory / f"{doc['id']}.json").write_text(json.dumps(doc, ensure_ascii=False),
                                                              encoding="utf-8")
        _TEMPLATE["dir"] = base
    return _TEMPLATE["dir"]


@pytest.fixture
def api_client(runtime_dir, world):
    """TestClient over the real app, backed by a JSON store in a temp dir, seeded from world.json."""
    import shutil

    from fastapi.testclient import TestClient

    from backend.src import api, security
    from backend.src.store import JsonStore

    template = _seeded_template(world)
    target = runtime_dir / "store"
    shutil.copytree(template, target)
    store = JsonStore(target)
    app = api.create_app(store, limiter=security.RateLimiter(max_per_minute=100_000))
    with TestClient(app, raise_server_exceptions=False) as client:
        client.store = store  # type: ignore[attr-defined]
        yield client


@pytest.fixture
def idem_headers():
    counter = {"n": 0}

    def make(prefix: str = "test-key") -> dict:
        counter["n"] += 1
        return {"Idempotency-Key": f"{prefix}-{counter['n']:06d}"}

    return make
