"""Supplier Trust Score: neutral prior, shrinkage, dispatch-failure penalty, determinism, HTTP route."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src.features import trust
from backend.src.store import InMemoryStore

SUPPLIER = "S-100"


def _store(verified: bool = False, supplier_id: str = SUPPLIER) -> InMemoryStore:
    st = InMemoryStore()
    st.put("suppliers", {
        "id": supplier_id, "name": "Test Dealer", "kind": "dealer", "cluster_id": "C-001",
        "lat": 18.7, "lng": 73.8, "verified": verified, "reliability_score": 0.5,
        "avg_dispatch_hours": 4.0,
    })
    return st


def _add_delivered(st, idx, *, on_time=True, supplier_id=SUPPLIER, stock=True):
    """One accepted offer that was delivered on time (or late), with timestamps."""
    rid = f"R-{idx:04d}"
    accepted_at = "2026-12-01T10:00:00Z"
    # eta 10h; on time = 5h later, late = 20h later
    delivered_at = "2026-12-01T15:00:00Z" if on_time else "2026-12-02T06:00:00Z"
    st.put("requests", {
        "id": rid, "factory_id": "F-001", "part_query": "bearing", "part_id": None,
        "qty_needed": 1, "urgency": "planned", "status": "delivered",
        "created_at": "2026-12-01T08:00:00Z", "updated_at": delivered_at,
        "idempotency_key": f"idem-{rid}", "hold_expires_at": None,
        "assigned_supplier_id": supplier_id,
        "history": [
            {"at": "2026-12-01T09:00:00Z", "from": "open", "to": "matched", "actor": "system", "note": ""},
            {"at": accepted_at, "from": "held", "to": "accepted", "actor": "factory", "note": ""},
            {"at": delivered_at, "from": "dispatched", "to": "delivered", "actor": "supplier", "note": ""},
        ],
    })
    st.put("offers", {
        "id": f"O-{idx:04d}", "request_id": rid, "supplier_id": supplier_id,
        "stock_item_id": f"ST-{idx:05d}" if stock else None, "qty": 1, "price_inr": 100.0,
        "eta_hours": 10.0, "distance_km": 5.0, "score": 0.8, "state": "delivered",
    })


def _add_dispatch_failure(st, idx, supplier_id=SUPPLIER):
    rid = f"RF-{idx:04d}"
    st.put("requests", {
        "id": rid, "factory_id": "F-001", "part_query": "belt", "part_id": None,
        "qty_needed": 1, "urgency": "critical", "status": "matched",
        "created_at": "2026-12-01T08:00:00Z", "updated_at": "2026-12-01T12:00:00Z",
        "idempotency_key": f"idem-{rid}", "hold_expires_at": None,
        "assigned_supplier_id": "S-OTHER",
        "history": [
            {"at": "2026-12-01T09:00:00Z", "from": "open", "to": "matched", "actor": "system", "note": ""},
            {"at": "2026-12-01T10:00:00Z", "from": "accepted", "to": "dispatch_failed",
             "actor": supplier_id, "note": "truck broke down"},
            {"at": "2026-12-01T11:00:00Z", "from": "dispatch_failed", "to": "matched", "actor": "system", "note": ""},
        ],
    })
    st.put("offers", {
        "id": f"OF-{idx:04d}", "request_id": rid, "supplier_id": supplier_id,
        "stock_item_id": f"ST-F{idx:04d}", "qty": 1, "price_inr": 90.0,
        "eta_hours": 6.0, "distance_km": 4.0, "score": 0.7, "state": "accepted",
    })


def _score(st, supplier_id=SUPPLIER):
    return trust.get_supplier_trust(st, supplier_id)


# ---------------------------------------------------------------- neutral new supplier

def test_new_supplier_gets_neutral_score_of_50():
    result = _score(_store(verified=False))
    assert result["score"] == 50
    assert result["evidence"]["on_time"] == 0
    assert result["band"]["level"] == "low"
    assert result["band"]["samples"] == 0
    # with no evidence the band is wide, centred on the neutral score
    assert result["band"]["low"] < 50 < result["band"]["high"]


def test_new_supplier_is_neutral_not_punished_for_being_unverified():
    unverified = _score(_store(verified=False))["score"]
    assert unverified == 50


def test_verification_adds_but_does_not_inflate_a_new_supplier():
    verified = _score(_store(verified=True))["score"]
    assert 50 < verified < 60  # verification adds about 7.5 points, nothing more


def test_reasons_are_exactly_three_strings():
    reasons = _score(_store())["reasons"]
    assert len(reasons) == 3
    assert all(isinstance(r, str) and r for r in reasons)


def test_unknown_supplier_raises_key_error():
    with pytest.raises(KeyError):
        trust.get_supplier_trust(_store(), "S-MISSING")


# ---------------------------------------------------------------- shrinkage on a perfect record

def test_perfect_record_rises_above_neutral_but_stays_below_100_with_few_samples():
    st = _store(verified=True)
    for i in range(3):
        _add_delivered(st, i, on_time=True)
    result = _score(st)
    assert result["score"] > 50
    assert result["score"] < 100
    assert result["evidence"]["on_time"] == 3
    # 3 deliveries + 3 acceptances + 3 stock confirmations = 9 samples: medium, not high
    assert result["band"]["samples"] == 9
    assert result["band"]["level"] == "medium"


def test_perfect_record_never_reaches_100_even_with_many_samples():
    st = _store(verified=True)
    for i in range(200):
        _add_delivered(st, i, on_time=True)
    result = _score(st)
    assert result["score"] <= trust.MAX_SCORE
    assert result["score"] >= 95  # lots of evidence: close to, but not at, the ceiling
    assert result["band"]["level"] == "high"


def test_more_evidence_moves_a_perfect_record_up_monotonically():
    scores = []
    for n in (1, 3, 10, 40):
        st = _store(verified=True)
        for i in range(n):
            _add_delivered(st, i, on_time=True)
        scores.append(_score(st)["score"])
    assert scores == sorted(scores)
    assert len(set(scores)) > 1


def test_band_range_is_clipped_to_0_100():
    result = _score(_store())
    assert 0 <= result["band"]["low"] <= result["band"]["high"] <= 100


# ---------------------------------------------------------------- dispatch failures lower the score

def test_dispatch_failure_record_lowers_score_below_neutral():
    st = _store(verified=False)
    for i in range(3):
        _add_dispatch_failure(st, i)
    result = _score(st)
    assert result["score"] < 50
    assert result["evidence"]["dispatch_failed"] == 3
    assert any("dispatch failure" in r for r in result["reasons"])


def test_dispatch_failures_lower_score_compared_to_clean_record_with_same_volume():
    clean = _store(verified=True)
    failing = _store(verified=True)
    for i in range(4):
        _add_delivered(clean, i, on_time=True)
    for i in range(2):
        _add_delivered(failing, i, on_time=True)
    for i in range(2):
        _add_dispatch_failure(failing, i)
    assert _score(failing)["score"] < _score(clean)["score"]


def test_late_deliveries_lower_score_relative_to_on_time():
    on_time = _store()
    late = _store()
    for i in range(5):
        _add_delivered(on_time, i, on_time=True)
        _add_delivered(late, i, on_time=False)
    assert _score(late)["score"] < _score(on_time)["score"]
    assert _score(late)["evidence"]["late"] == 5


def test_declined_offers_lower_acceptance_and_score():
    st = _store()
    for i in range(6):
        st.put("offers", {
            "id": f"OD-{i}", "request_id": f"RD-{i}", "supplier_id": SUPPLIER, "stock_item_id": None,
            "qty": 1, "price_inr": 10.0, "eta_hours": 3.0, "distance_km": 2.0, "score": 0.1,
            "state": "rejected",
        })
    result = _score(st)
    assert result["evidence"]["declined"] == 6
    assert result["score"] < 50


# ---------------------------------------------------------------- determinism and structure

def test_scoring_is_deterministic_for_the_same_store_contents():
    st = _store(verified=True)
    for i in range(5):
        _add_delivered(st, i, on_time=i % 2 == 0)
    _add_dispatch_failure(st, 0)
    first = _score(st)
    for _ in range(5):
        assert _score(st) == first


def test_two_identically_built_stores_score_identically():
    def build():
        st = _store(verified=True)
        for i in range(4):
            _add_delivered(st, i, on_time=i != 1)
        _add_dispatch_failure(st, 9)
        return _score(st)

    assert build() == build()


def test_payload_shape_and_score_is_integer_in_range():
    result = _score(_store())
    assert set(result) >= {"supplier_id", "score", "band", "reasons", "components", "evidence", "version"}
    assert isinstance(result["score"], int) and 0 <= result["score"] <= 99
    assert set(result["band"]) == {"level", "low", "high", "samples"}
    assert result["band"]["level"] in {"low", "medium", "high"}


def test_offers_for_other_suppliers_do_not_leak_into_score():
    st = _store()
    _add_delivered(st, 0, on_time=True, supplier_id="S-OTHER")
    _add_dispatch_failure(st, 1, supplier_id="S-OTHER")
    result = _score(st)
    assert result["score"] == 50
    assert result["evidence"]["dispatch_failed"] == 0


def test_explicit_stock_checks_count_as_confirmations_and_contradictions():
    st = _store()
    st.put("stock", {"id": "ST-A", "supplier_id": SUPPLIER, "raw_name": "x", "part_id": None,
                     "part_number_raw": "", "spec_raw": "", "qty": 3, "qty_raw": "3",
                     "unit_raw": "nos", "source": "app", "observed_at": "2026-12-01T00:00:00Z",
                     "expires_at": "2027-01-01T00:00:00Z", "confidence": 0.9, "stock_check": "in_stock"})
    st.put("stock", {"id": "ST-B", "supplier_id": SUPPLIER, "raw_name": "y", "part_id": None,
                     "part_number_raw": "", "spec_raw": "", "qty": 0, "qty_raw": "0",
                     "unit_raw": "nos", "source": "app", "observed_at": "2026-12-01T00:00:00Z",
                     "expires_at": "2027-01-01T00:00:00Z", "confidence": 0.9, "stock_check": "out_of_stock"})
    ev = trust.collect_evidence(st, SUPPLIER)
    assert ev.stock_confirmed == 1
    assert ev.stock_contradicted == 1


def test_request_without_timestamps_is_not_counted_as_on_time_sample():
    st = _store()
    st.put("requests", {
        "id": "R-NOTS", "factory_id": "F-001", "part_query": "x", "part_id": None, "qty_needed": 1,
        "urgency": "planned", "status": "delivered", "created_at": "2026-12-01T08:00:00Z",
        "updated_at": "2026-12-01T09:00:00Z", "idempotency_key": "idem-x", "hold_expires_at": None,
        "assigned_supplier_id": SUPPLIER, "history": [],
    })
    ev = trust.collect_evidence(st, SUPPLIER)
    assert ev.on_time == 0 and ev.late == 0


# ---------------------------------------------------------------- HTTP route

@pytest.fixture
def client():
    st = _store(verified=True)
    _add_delivered(st, 0, on_time=True)
    app = FastAPI()
    app.include_router(trust.router)
    app.dependency_overrides[trust._store_dependency] = lambda: st
    return TestClient(app)


def test_route_returns_score_for_known_supplier(client):
    resp = client.get(f"/api/v1/features/trust/{SUPPLIER}")
    assert resp.status_code == 200
    body = resp.json()
    assert 0 <= body["score"] <= 99
    assert body["supplier_id"] == SUPPLIER
    assert len(body["reasons"]) == 3


def test_route_404_for_unknown_supplier(client):
    resp = client.get("/api/v1/features/trust/S-NOPE")
    assert resp.status_code == 404


def test_route_prefix_is_fixed():
    assert trust.router.prefix == "/api/v1/features/trust"
