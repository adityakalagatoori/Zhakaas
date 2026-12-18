"""Tests for the Mutual-Aid Pool feature (backend/src/features/mutual_aid.py).

Uses an InMemoryStore so nothing touches data/runtime. A FastAPI app mounts only this
feature's router, and the store dependency is overridden to the in-memory instance.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src.features import mutual_aid as ma
from backend.src.store import InMemoryStore

BASE = "/api/v1/features/pool"
T0 = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)


@pytest.fixture
def clock(monkeypatch):
    state = {"now": T0}
    monkeypatch.setattr(ma, "_now", lambda: state["now"])
    return state


@pytest.fixture
def mem():
    st = InMemoryStore()
    ma.register_collections()
    # InMemoryStore was built before register_collections ran in some orders, so make sure
    # the new buckets exist on this instance too.
    for name in ma.POOL_COLLECTIONS:
        st._data.setdefault(name, {})
    st.create("clusters", {"id": "C-001", "name": "MIDC Chakan", "city": "Pune",
                           "lat": 18.76, "lng": 73.86})
    st.create("clusters", {"id": "C-002", "name": "MIHAN Nagpur", "city": "Nagpur",
                           "lat": 21.05, "lng": 79.05})
    for fid, cid in (("F-001", "C-001"), ("F-002", "C-001"), ("F-003", "C-001"),
                     ("F-004", "C-002")):
        st.create("factories", {"id": fid, "name": f"Factory {fid}", "cluster_id": cid,
                                "lat": 18.7, "lng": 73.8, "nic_code": "29100",
                                "downtime_cost_per_hour_inr": 1000.0})
    st.create("parts", {"id": "P-BRG-25", "canonical_name": "Deep groove bearing 6205",
                        "category": "bearing", "part_number": "6205-2RS", "aliases": [],
                        "spec": {"bore_mm": 25}, "unit": "nos"})
    st.create("parts", {"id": "P-BELT-1", "canonical_name": "V-belt B68", "category": "belt",
                        "part_number": "B68", "aliases": [], "spec": {}, "unit": "nos"})
    return st


@pytest.fixture
def client(mem, clock):
    app = FastAPI()
    app.include_router(ma.router)
    app.dependency_overrides[ma._store] = lambda: mem
    return TestClient(app)


def pledge(client, factory, qty=1, on_hand=3, part="P-BRG-25"):
    return client.post(f"{BASE}/pledge", json={
        "factory_id": factory, "part_id": part, "qty": qty, "on_hand": on_hand})


def borrow(client, factory, qty=1, part="P-BRG-25"):
    return client.post(f"{BASE}/borrow", json={
        "factory_id": factory, "part_id": part, "qty": qty})


def give_back(client, factory, borrow_id):
    return client.post(f"{BASE}/return", json={"factory_id": factory, "borrow_id": borrow_id})


def available(client, cluster, part="P-BRG-25"):
    body = client.get(f"{BASE}/{cluster}").json()
    for row in body["parts"]:
        if row["part_id"] == part:
            return row["available"]
    return 0


# ----- pledge and keep-one rule -----
def test_pledge_creates_open_pledge_with_30_day_expiry(client, clock):
    r = pledge(client, "F-001", qty=2, on_hand=5)
    assert r.status_code == 201
    doc = r.json()
    assert doc["cluster_id"] == "C-001"
    assert doc["lent_qty"] == 0
    expires = datetime.fromisoformat(doc["expires_at"].replace("Z", "+00:00"))
    assert expires - T0 == timedelta(days=30)


def test_keep_one_rule_blocks_pledging_last_unit(client):
    r = pledge(client, "F-001", qty=2, on_hand=2)  # would leave zero units
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "KEEP_ONE_RULE"
    assert r.json()["error"]["fields"]["max_pledgeable"] == 1


def test_keep_one_rule_counts_existing_open_pledges(client):
    assert pledge(client, "F-001", qty=1, on_hand=3).status_code == 201
    assert pledge(client, "F-001", qty=1, on_hand=3).status_code == 201  # 2 of 3 pledged
    r = pledge(client, "F-001", qty=1, on_hand=3)  # would leave zero
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "KEEP_ONE_RULE"


def test_keep_one_allows_exactly_on_hand_minus_one(client):
    assert pledge(client, "F-001", qty=4, on_hand=5).status_code == 201


def test_keep_one_is_per_part(client):
    assert pledge(client, "F-001", qty=2, on_hand=3, part="P-BRG-25").status_code == 201
    assert pledge(client, "F-001", qty=2, on_hand=3, part="P-BELT-1").status_code == 201


def test_expired_pledges_no_longer_count_against_keep_one(client, clock):
    assert pledge(client, "F-001", qty=2, on_hand=3).status_code == 201
    clock["now"] = T0 + timedelta(days=31)
    assert pledge(client, "F-001", qty=2, on_hand=3).status_code == 201


def test_pledge_rejects_unknown_factory_and_part(client):
    assert pledge(client, "F-999").status_code == 404
    assert client.post(f"{BASE}/pledge", json={
        "factory_id": "F-001", "part_id": "P-NOPE", "qty": 1, "on_hand": 3}).status_code == 404


def test_pledge_rejects_bad_input(client):
    assert client.post(f"{BASE}/pledge", json={
        "factory_id": "F-001", "part_id": "P-BRG-25", "qty": 0, "on_hand": 3}).status_code == 422
    assert client.post(f"{BASE}/pledge", json={
        "factory_id": "F-001", "part_id": "P-BRG-25", "qty": 1, "on_hand": 3,
        "extra": True}).status_code == 422
    assert client.post(f"{BASE}/pledge", json={
        "factory_id": "../etc", "part_id": "P-BRG-25", "qty": 1, "on_hand": 3}).status_code == 422


# ----- borrow, fair use, availability -----
def test_borrow_needs_own_pledge_cap_even_when_pool_has_stock(client):
    pledge(client, "F-002", qty=2, on_hand=5)
    pledge(client, "F-003", qty=1, on_hand=5)
    pledge(client, "F-001", qty=1, on_hand=5)  # borrower's own pledge gives a cap of 1
    r = borrow(client, "F-001", qty=2)
    assert r.json()["error"]["code"] == "FAIR_USE_EXCEEDED"
    assert borrow(client, "F-001", qty=1).status_code == 201


def test_fair_use_cap_is_units_pledged_in_last_30_days(client, clock):
    pledge(client, "F-002", qty=5, on_hand=10)
    pledge(client, "F-001", qty=2, on_hand=10)
    r = borrow(client, "F-001", qty=3)
    assert r.status_code == 409
    err = r.json()["error"]
    assert err["code"] == "FAIR_USE_EXCEEDED"
    assert err["fields"]["borrow_cap"] == 2
    r = borrow(client, "F-001", qty=2)
    assert r.status_code == 201


def test_fair_use_ignores_pledges_older_than_30_days(client, clock):
    pledge(client, "F-002", qty=5, on_hand=10)
    pledge(client, "F-001", qty=2, on_hand=10)
    clock["now"] = T0 + timedelta(days=30, minutes=1)
    r = borrow(client, "F-001", qty=1)
    assert r.json()["error"]["code"] == "FAIR_USE_EXCEEDED"
    assert r.json()["error"]["fields"]["borrow_cap"] == 0


def test_fair_use_counts_outstanding_loans_against_cap(client):
    pledge(client, "F-002", qty=5, on_hand=10)
    pledge(client, "F-001", qty=2, on_hand=10)
    assert borrow(client, "F-001", qty=2).status_code == 201
    r = borrow(client, "F-001", qty=1)  # cap now 2 - 2 = 0
    assert r.status_code == 409
    assert r.json()["error"]["fields"]["borrow_cap"] == 0


def test_borrower_with_no_pledges_cannot_borrow(client):
    pledge(client, "F-002", qty=5, on_hand=10)
    r = borrow(client, "F-003", qty=1)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "FAIR_USE_EXCEEDED"


def test_borrow_fails_when_pool_is_short(client):
    pledge(client, "F-002", qty=1, on_hand=5)
    pledge(client, "F-001", qty=3, on_hand=10)
    r = borrow(client, "F-001", qty=2)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "POOL_INSUFFICIENT"
    assert r.json()["error"]["fields"]["available"] == 1


def test_borrow_never_uses_borrowers_own_pledge(client):
    pledge(client, "F-001", qty=2, on_hand=10)
    pledge(client, "F-002", qty=1, on_hand=10)
    r = borrow(client, "F-001", qty=2)  # cap 2 ok, but only F-002's 1 unit is lendable
    assert r.json()["error"]["code"] == "POOL_INSUFFICIENT"


def test_borrow_does_not_cross_clusters(client):
    pledge(client, "F-004", qty=2, on_hand=10)  # C-002
    pledge(client, "F-001", qty=2, on_hand=10)  # C-001
    r = borrow(client, "F-001", qty=1)
    assert r.json()["error"]["code"] == "POOL_INSUFFICIENT"


def test_borrow_allocates_oldest_pledge_first_and_splits(client, clock):
    pledge(client, "F-002", qty=1, on_hand=5)
    clock["now"] = T0 + timedelta(days=1)
    pledge(client, "F-003", qty=2, on_hand=5)
    pledge(client, "F-001", qty=3, on_hand=10)
    r = borrow(client, "F-001", qty=2)
    assert r.status_code == 201
    loans = r.json()["loans"]
    assert [(loan["lender_id"], loan["qty"]) for loan in loans] == [("F-002", 1), ("F-003", 1)]
    assert all(loan["status"] == "active" for loan in loans)


def test_borrow_rejects_unknown_part_and_bad_qty(client):
    assert client.post(f"{BASE}/borrow", json={
        "factory_id": "F-001", "part_id": "P-NOPE", "qty": 1}).status_code == 404
    assert borrow(client, "F-001", qty=0).status_code == 422


# ----- return restores availability -----
def test_return_restores_availability(client):
    pledge(client, "F-002", qty=2, on_hand=5)
    pledge(client, "F-001", qty=2, on_hand=5)
    assert available(client, "C-001") == 4
    bid = borrow(client, "F-001", qty=2).json()["borrow_id"]
    assert available(client, "C-001") == 2
    r = give_back(client, "F-001", bid)
    assert r.status_code == 200
    assert r.json()["returned_qty"] == 2
    assert available(client, "C-001") == 4


def test_return_restores_borrow_cap(client):
    pledge(client, "F-002", qty=5, on_hand=10)
    pledge(client, "F-001", qty=2, on_hand=10)
    bid = borrow(client, "F-001", qty=2).json()["borrow_id"]
    assert borrow(client, "F-001", qty=1).status_code == 409
    give_back(client, "F-001", bid)
    assert borrow(client, "F-001", qty=2).status_code == 201


def test_return_twice_is_rejected(client):
    pledge(client, "F-002", qty=2, on_hand=5)
    pledge(client, "F-001", qty=1, on_hand=5)
    bid = borrow(client, "F-001", qty=1).json()["borrow_id"]
    assert give_back(client, "F-001", bid).status_code == 200
    r = give_back(client, "F-001", bid)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "ALREADY_RETURNED"
    assert available(client, "C-001") == 3  # not double-counted


def test_only_borrower_can_return(client):
    pledge(client, "F-002", qty=2, on_hand=5)
    pledge(client, "F-001", qty=1, on_hand=5)
    bid = borrow(client, "F-001", qty=1).json()["borrow_id"]
    r = give_back(client, "F-002", bid)
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "NOT_BORROWER"


def test_return_unknown_borrow_is_404(client):
    r = give_back(client, "F-001", "BR-doesnotexist")
    assert r.status_code == 404


def test_expired_pledge_units_not_lendable_but_loan_still_returns(client, clock):
    pledge(client, "F-002", qty=2, on_hand=5)
    pledge(client, "F-001", qty=1, on_hand=5)
    bid = borrow(client, "F-001", qty=1).json()["borrow_id"]
    clock["now"] = T0 + timedelta(days=31)
    assert available(client, "C-001") == 0
    pledge(client, "F-003", qty=1, on_hand=5)  # fresh pledge gives F-003 a fair-use cap of 1
    r = borrow(client, "F-003", qty=1)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "POOL_INSUFFICIENT"
    assert give_back(client, "F-001", bid).status_code == 200


# ----- snapshot -----
def test_snapshot_shape_and_unknown_cluster(client):
    pledge(client, "F-002", qty=2, on_hand=5)
    body = client.get(f"{BASE}/C-001").json()
    assert body["cluster_id"] == "C-001"
    assert body["parts"] == [{"part_id": "P-BRG-25", "pledged_open": 2,
                              "lent_out": 0, "available": 2}]
    assert len(body["pledges"]) == 1 and body["pledges"][0]["open"] is True
    assert body["active_loans"] == []
    assert client.get(f"{BASE}/C-404").status_code == 404


def test_snapshot_isolated_per_cluster(client):
    pledge(client, "F-004", qty=2, on_hand=5)  # C-002
    assert client.get(f"{BASE}/C-001").json()["parts"] == []


# ----- store registration -----
def test_register_collections_is_idempotent_and_allows_store_access(tmp_path, monkeypatch):
    from backend.src import store as store_mod

    monkeypatch.setattr(store_mod, "COLLECTIONS", frozenset(store_mod.COLLECTIONS))
    ma.register_collections()
    ma.register_collections()
    assert set(ma.POOL_COLLECTIONS) <= store_mod.COLLECTIONS
    st = store_mod.JsonStore(tmp_path)
    st.put(ma.PLEDGE_COLLECTION, {"id": "PL-x1"})
    assert st.get(ma.PLEDGE_COLLECTION, "PL-x1") == {"id": "PL-x1"}


def test_failed_borrow_leaves_no_partial_writes(client):
    pledge(client, "F-002", qty=1, on_hand=5)
    pledge(client, "F-001", qty=3, on_hand=10)
    before = client.get(f"{BASE}/C-001").json()["parts"]
    assert borrow(client, "F-001", qty=3).status_code == 409  # pool has only 1
    assert client.get(f"{BASE}/C-001").json()["parts"] == before
    assert client.get(f"{BASE}/C-001").json()["active_loans"] == []
