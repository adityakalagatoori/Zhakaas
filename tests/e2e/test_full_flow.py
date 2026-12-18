"""End-to-end SpareSetu flow through the real FastAPI app (fastapi.testclient).

Runs against backend/src/api.py with STORE_BACKEND=json and SPARESETU_RUNTIME_DIR set to a
pytest tmp_path, so nothing touches data/runtime.

Nothing is hand-seeded for the flow under test: stock is posted through POST /stock, the factory
raises a request through POST /requests, and creating the request runs dispatch.attach_offers,
which matches the part and creates the offers from in-stock rows. The test then drives the
request through the workflow routes only.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

P = "/api/v1"
T0 = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)


# --------------------------------------------------------------------------- fixtures

@pytest.fixture
def clock(monkeypatch):
    """Controllable clock injected into api._now (used by every route and by expiry)."""
    state = {"now": T0}
    from backend.src import api

    monkeypatch.setattr(api, "_now", lambda: state["now"])
    return state


@pytest.fixture
def app_env(tmp_path, monkeypatch):
    """Fresh JSON-backed store in tmp_path, then a fresh app bound to it."""
    monkeypatch.setenv("STORE_BACKEND", "json")
    monkeypatch.setenv("SPARESETU_RUNTIME_DIR", str(tmp_path))

    from backend.src import security, store as store_mod

    store_mod.reset_store()
    st = store_mod.get_store()
    from backend.src import api

    app = api.create_app(st, limiter=security.RateLimiter(max_per_minute=100_000))
    yield {"store": st, "app": app}
    store_mod.reset_store()


@pytest.fixture
def seeded(app_env):
    """One cluster, two factories, three suppliers (dealer, repair shop, factory), two parts."""
    st = app_env["store"]
    st.put("clusters", {
        "id": "C-001", "name": "MIDC Chakan", "city": "Pune", "lat": 18.76, "lng": 73.86,
    })
    for fid, name, lat, lng in (
        ("F-001", "Buyer Alpha Auto", 18.74, 73.85),
        ("F-002", "Buyer Beta Castings", 18.75, 73.86),
    ):
        st.put("factories", {
            "id": fid, "name": name, "cluster_id": "C-001", "lat": lat, "lng": lng,
            "nic_code": "29100", "contact_phone": "9876543210",
            "downtime_cost_per_hour_inr": 50000.0,
        })
    suppliers = {
        "S-DEALER": ("Chakan Bearing Dealer", "dealer", 18.78, 73.88, 0.9, 4),
        "S-REPAIR": ("Pune Repair Works", "repair_shop", 18.80, 73.90, 0.7, 6),
        "S-FACTORY": ("Bhosari Spare Stores", "factory", 18.70, 73.80, 0.5, 8),
    }
    for sid, (name, kind, lat, lng, rel, dispatch) in suppliers.items():
        st.put("suppliers", {
            "id": sid, "name": name, "kind": kind, "cluster_id": "C-001", "lat": lat,
            "lng": lng, "verified": True, "reliability_score": rel,
            "avg_dispatch_hours": dispatch, "counterfeit_flagged": False,
        })
    st.put("parts", {
        "id": "P-BRG-6205", "canonical_name": "Deep groove ball bearing 6205",
        "category": "bearing", "part_number": "6205-2RS",
        "aliases": ["bearing 6205", "6205 bearing", "बेयरिंग 6205"],
        "spec": {"bore_mm": 25, "od_mm": 52, "width_mm": 15}, "unit": "nos",
    })
    st.put("parts", {
        "id": "P-BELT-A38", "canonical_name": "V-belt A38",
        "category": "belt", "part_number": "A38",
        "aliases": ["v belt a38", "vbelt a38"],
        "spec": {"length_mm": 965}, "unit": "nos",
    })
    return {"store": st, "app": app_env["app"]}


def _client(app):
    return TestClient(app, raise_server_exceptions=False)


def _stock(client, supplier_id, raw_name, qty_raw, part_number=None):
    body = {"supplier_id": supplier_id, "raw_name": raw_name, "qty_raw": qty_raw, "source": "app"}
    if part_number:
        body["part_number_raw"] = part_number
    resp = client.post(f"{P}/stock", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


def _raise_request(client, body, key):
    resp = client.post(f"{P}/requests", json=body, headers={"Idempotency-Key": key})
    assert resp.status_code == 201, resp.text
    return resp.json()


def _transition(client, request_id, to, actor, note=""):
    resp = client.post(f"{P}/requests/{request_id}/transition",
                       json={"to": to, "actor": actor, "note": note})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _hops(history):
    return [(h["from"], h["to"]) for h in history]


# --------------------------------------------------------------------------- test 1: full flow

def test_full_flow_request_to_closed_with_idempotency(seeded, clock):
    client = _client(seeded["app"])

    # Factory-side search finds the bearing in the catalogue.
    match = client.post(f"{P}/parts/match", json={"text": "bearing 6205"})
    assert match.status_code == 200, match.text

    # Suppliers post stock; the system matches it to catalogue parts on intake.
    dealer_row = _stock(client, "S-DEALER", "Bearing 6205 2RS", "5", part_number="6205-2RS")
    repair_row = _stock(client, "S-REPAIR", "V belt A38", "3")
    factory_row = _stock(client, "S-FACTORY", "Bearing 6205 sealed", "2", part_number="6205-2RS")
    assert dealer_row["part_id"] == "P-BRG-6205"
    assert repair_row["part_id"] == "P-BELT-A38"
    assert factory_row["part_id"] == "P-BRG-6205"

    # Factory raises the request. Creating it matches the part and creates the offers.
    # The query carries the part number: a bare alias such as "bearing 6205" scores 0.7, below
    # the 0.8 threshold (see the strict xfail at the bottom of this file).
    headers = {"Idempotency-Key": "e2e-flow-key-0001"}
    body = {"factory_id": "F-001", "part_query": "bearing 6205 2RS", "qty_needed": 2,
            "urgency": "line_down"}
    created = client.post(f"{P}/requests", json=body, headers=headers)
    assert created.status_code == 201, created.text
    req = created.json()
    rid = req["id"]
    assert req["status"] == "matched", req
    assert req["part_id"] == "P-BRG-6205"
    assert req["history"][0]["to"] == "open"

    record = client.get(f"{P}/requests/{rid}").json()
    offers = {o["supplier_id"]: o for o in record["offers"]}
    assert set(offers) == {"S-DEALER", "S-FACTORY"}, record["offers"]
    assert all(o["state"] == "offered" for o in offers.values())
    assert all(o["request_id"] == rid for o in offers.values())
    assert offers["S-DEALER"]["score"] > offers["S-FACTORY"]["score"]

    clock["now"] = T0 + timedelta(minutes=2)
    held = _transition(client, rid, "held", "ops:dispatcher", "hold best supplier")
    assert held["assigned_supplier_id"] == "S-DEALER"
    assert held["hold_expires_at"] is not None

    clock["now"] = T0 + timedelta(minutes=3)
    _transition(client, rid, "accepted", "S-DEALER", "supplier accepts")
    clock["now"] = T0 + timedelta(minutes=10)
    _transition(client, rid, "dispatched", "S-DEALER", "goods dispatched")
    clock["now"] = T0 + timedelta(minutes=60)
    _transition(client, rid, "delivered", "F-001", "received at gate")
    clock["now"] = T0 + timedelta(minutes=61)
    final = _transition(client, rid, "closed", "ops:dispatcher", "closed")
    assert final["status"] == "closed"

    # History records every transition in order, with actors and timestamps non-decreasing.
    got = client.get(f"{P}/requests/{rid}")
    assert got.status_code == 200, got.text
    record = got.json()
    assert _hops(record["history"]) == [
        (None, "open"),
        ("open", "matched"),
        ("matched", "held"),
        ("held", "accepted"),
        ("accepted", "dispatched"),
        ("dispatched", "delivered"),
        ("delivered", "closed"),
    ]
    stamps = [h["at"] for h in record["history"]]
    assert stamps == sorted(stamps)
    assert record["history"][-1]["actor"] == "ops:dispatcher"
    accepted_offers = [o for o in record["offers"] if o["state"] == "accepted"]
    assert [o["supplier_id"] for o in accepted_offers] == ["S-DEALER"]

    # Same Idempotency-Key and same body returns the original request, not a duplicate.
    replay = client.post(f"{P}/requests", json=body, headers=headers)
    assert replay.status_code in (200, 201), replay.text
    assert replay.json()["id"] == rid
    listed = client.get(f"{P}/requests", params={"factory_id": "F-001"}).json()["items"]
    assert [r["id"] for r in listed].count(rid) == 1
    assert len(listed) == 1

    # Same key with a different body is refused.
    clash = client.post(f"{P}/requests", json={**body, "qty_needed": 9}, headers=headers)
    assert clash.status_code == 409, clash.text


# --------------------------------------------------------------------------- test 2: hold expiry

def test_expired_hold_reassigns_to_next_supplier(seeded, clock):
    client = _client(seeded["app"])

    _stock(client, "S-DEALER", "Bearing 6205 2RS", "5", part_number="6205-2RS")
    _stock(client, "S-REPAIR", "Bearing 6205 open", "4", part_number="6205-2RS")
    _stock(client, "S-FACTORY", "Bearing 6205 sealed", "2", part_number="6205-2RS")

    body = {"factory_id": "F-001", "part_query": "bearing 6205 2RS", "qty_needed": 2,
            "urgency": "line_down"}
    created = _raise_request(client, body, "e2e-expiry-key-0001")
    rid = created["id"]
    assert created["status"] == "matched", created

    clock["now"] = T0 + timedelta(minutes=2)
    first = _transition(client, rid, "held", "ops:dispatcher")
    assert first["assigned_supplier_id"] == "S-DEALER"
    first_deadline = datetime.fromisoformat(first["hold_expires_at"])

    # Dealer never answers. Just before the deadline the hold is still live.
    clock["now"] = first_deadline - timedelta(seconds=1)
    still_held = client.get(f"{P}/requests/{rid}").json()
    assert still_held["status"] == "held"
    assert still_held["assigned_supplier_id"] == "S-DEALER"

    # After the deadline, a read expires the hold and returns the request to matched.
    clock["now"] = first_deadline + timedelta(seconds=1)
    expired = client.get(f"{P}/requests/{rid}").json()
    assert expired["status"] == "matched"
    assert expired["assigned_supplier_id"] is None
    assert expired["hold_expires_at"] is None
    assert _hops(expired["history"])[-1] == ("held", "matched")
    assert expired["history"][-1]["actor"] == "system"
    assert "S-DEALER" in expired["excluded_supplier_ids"]
    dealer_offer = next(o for o in expired["offers"] if o["supplier_id"] == "S-DEALER")
    assert dealer_offer["state"] == "expired"

    # Next hold goes to the best remaining supplier, never the excluded dealer.
    clock["now"] = first_deadline + timedelta(seconds=2)
    second = _transition(client, rid, "held", "ops:dispatcher", "reassign after expiry")
    assert second["assigned_supplier_id"] == "S-REPAIR"
    assert second["status"] == "held"
    assert "S-DEALER" in second["excluded_supplier_ids"]

    final = client.get(f"{P}/requests/{rid}").json()
    assert _hops(final["history"]) == [
        (None, "open"),
        ("open", "matched"),
        ("matched", "held"),
        ("held", "matched"),
        ("matched", "held"),
    ]
    held_offers = [o["supplier_id"] for o in final["offers"] if o["state"] == "held"]
    assert held_offers == ["S-REPAIR"]


# --------------------------------------------------------------------------- test 3: unknown part

def test_request_for_unknown_part_ends_in_no_match(seeded, clock):
    client = _client(seeded["app"])

    # Stock exists for a different part, so there is something to match against.
    _stock(client, "S-DEALER", "Bearing 6205 2RS", "5", part_number="6205-2RS")

    body = {"factory_id": "F-001", "part_query": "hydraulic gearbox zq-9999", "qty_needed": 1,
            "urgency": "planned"}
    created = _raise_request(client, body, "e2e-nomatch-key-0001")
    rid = created["id"]
    assert created["status"] == "no_match", created
    assert created["part_id"] is None
    assert created["assigned_supplier_id"] is None

    record = client.get(f"{P}/requests/{rid}").json()
    assert record["status"] == "no_match"
    assert record["offers"] == []
    assert _hops(record["history"]) == [(None, "open"), ("open", "no_match")]
    assert record["history"][-1]["actor"] == "system"


# --------------------------------------------------------------------------- known source bug

@pytest.mark.xfail(
    strict=True,
    reason=("Source bug (backend/src/matcher.py + api.py): a stock row whose name is an exact "
            "catalogue alias ('6205 bearing') scores 0.7, below MATCH_CONFIDENCE_THRESHOLD 0.8, "
            "so POST /stock leaves part_id null even though the name is a known alias."),
)
def test_exact_alias_stock_row_is_matched(seeded, clock):
    client = _client(seeded["app"])
    row = _stock(client, "S-FACTORY", "6205 bearing", "2")
    assert row["part_id"] == "P-BRG-6205"
