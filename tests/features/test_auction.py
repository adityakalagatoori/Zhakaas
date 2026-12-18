"""Tests for the Fast Reverse Auction feature (backend/src/features/auction.py)."""

from __future__ import annotations

import random
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src.features import auction
from backend.src.features.auction import (
    AuctionError,
    BidWindowClosed,
    WindowStillOpen,
    close_auction,
    score_bids,
    submit_bid,
)
from backend.src.store import InMemoryStore
from backend.src import workflow

T0 = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)
FACTORY = {"id": "F-001", "name": "Buyer One", "cluster_id": "C-001", "lat": 18.76, "lng": 73.86,
           "nic_code": "29100", "downtime_cost_per_hour_inr": 1000.0}


def _supplier(sid: str, lat: float = 18.78, lng: float = 73.88, reliability: float = 0.7,
              verified: bool = True, kind: str = "dealer") -> dict:
    return {"id": sid, "name": f"Supplier {sid}", "kind": kind, "cluster_id": "C-001",
            "lat": lat, "lng": lng, "verified": verified, "reliability_score": reliability,
            "avg_dispatch_hours": 2, "counterfeit_flagged": False}


@pytest.fixture
def store() -> InMemoryStore:
    s = InMemoryStore()
    s.put("factories", dict(FACTORY))
    s.put("suppliers", _supplier("S-001"))
    s.put("suppliers", _supplier("S-002", lat=18.80, lng=73.90, reliability=0.7))
    s.put("suppliers", _supplier("S-003", lat=18.79, lng=73.89, reliability=0.7))
    s.put("suppliers", _supplier("S-FAR", lat=21.06, lng=79.06))
    return s


@pytest.fixture
def rid(store) -> str:
    req = workflow.create_request(store, "F-001", "bearing 6205 2RS", 2, "line_down", "auction-key-1", T0)
    return req["id"]


def _at(minutes: float) -> datetime:
    return T0 + timedelta(minutes=minutes)


# --------------------------------------------------------------------------- #
# Window and late bids
# --------------------------------------------------------------------------- #
def test_late_bid_is_rejected(store, rid):
    submit_bid(store, rid, "S-001", 500, 4, _at(0))            # opens the 20 min window
    submit_bid(store, rid, "S-002", 480, 3, _at(19.9))         # still inside the window
    with pytest.raises(BidWindowClosed):
        submit_bid(store, rid, "S-003", 300, 1, _at(20))       # exactly at close: rejected
    with pytest.raises(BidWindowClosed):
        submit_bid(store, rid, "S-003", 300, 1, _at(45))
    bids = [o for o in store.list("offers", request_id=rid) if o.get("source") == "auction"]
    assert {b["supplier_id"] for b in bids} == {"S-001", "S-002"}


def test_custom_window_length(store, rid):
    submit_bid(store, rid, "S-001", 500, 4, _at(0), window_minutes=5)
    with pytest.raises(BidWindowClosed):
        submit_bid(store, rid, "S-002", 500, 4, _at(5))


def test_close_before_window_end_is_refused(store, rid):
    submit_bid(store, rid, "S-001", 500, 4, _at(0))
    with pytest.raises(WindowStillOpen):
        close_auction(store, rid, _at(10))
    assert store.get("requests", rid)["status"] == "open"


# --------------------------------------------------------------------------- #
# Winner selection
# --------------------------------------------------------------------------- #
def test_lowest_price_alone_does_not_win_when_eta_is_worse(store, rid):
    submit_bid(store, rid, "S-001", 100, 10, _at(0))   # cheapest, but slow
    submit_bid(store, rid, "S-002", 120, 2, _at(5))    # dearer, much faster
    result = close_auction(store, rid, _at(21))
    assert result["status"] == "awarded"
    assert result["winner"] == "S-002"
    assert store.get("requests", rid)["assigned_supplier_id"] == "S-002"


def test_lowest_price_wins_when_eta_is_equal(store, rid):
    submit_bid(store, rid, "S-001", 120, 3, _at(0))
    submit_bid(store, rid, "S-002", 100, 3, _at(5))
    assert close_auction(store, rid, _at(21))["winner"] == "S-002"


def test_score_weights_are_eta_60_price_25_reliability_15(store, rid):
    assert auction.W_ETA == pytest.approx(0.60)
    assert auction.W_PRICE == pytest.approx(0.25)
    assert auction.W_RELIABILITY == pytest.approx(0.15)
    ranked = score_bids([
        {"supplier_id": "A", "price_inr": 100, "eta_hours": 4, "reliability_score": 1.0,
         "submitted_at": _at(0).isoformat()},
        {"supplier_id": "B", "price_inr": 200, "eta_hours": 2, "reliability_score": 0.0,
         "submitted_at": _at(0).isoformat()},
    ])
    # A: eta 0.5*0.6 + price 1*0.25 + rel 1*0.15 = 0.70 ; B: eta 1*0.6 + price 0.5*0.25 + 0 = 0.725
    assert ranked[0]["supplier_id"] == "B"
    assert ranked[0]["score"] == pytest.approx(0.725, abs=1e-6)
    assert ranked[1]["score"] == pytest.approx(0.70, abs=1e-6)


def test_tie_is_broken_deterministically_by_earlier_bid(store, rid):
    submit_bid(store, rid, "S-002", 100, 3, _at(4))
    submit_bid(store, rid, "S-001", 100, 3, _at(1))    # identical terms, bid first
    result = close_auction(store, rid, _at(30))
    assert result["winner"] == "S-001"
    assert [b["score"] for b in result["bids"]][0] == [b["score"] for b in result["bids"]][1]


def test_tie_with_identical_time_breaks_on_supplier_id(store, rid):
    submit_bid(store, rid, "S-003", 100, 3, _at(1))
    submit_bid(store, rid, "S-002", 100, 3, _at(1))
    assert close_auction(store, rid, _at(21))["winner"] == "S-002"


def test_result_is_independent_of_bid_arrival_order():
    base = [
        {"supplier_id": f"S-{i:03d}", "price_inr": float(100 + (i * 7) % 5),
         "eta_hours": float(2 + (i * 3) % 4), "reliability_score": 0.5 + (i % 3) * 0.1,
         "submitted_at": _at(i % 4).isoformat()}
        for i in range(12)
    ]
    expected = score_bids(base)[0]["supplier_id"]
    rng = random.Random(42)
    for _ in range(50):
        shuffled = base[:]
        rng.shuffle(shuffled)
        assert score_bids(shuffled)[0]["supplier_id"] == expected


def test_score_bids_does_not_mutate_inputs():
    bids = [{"supplier_id": "A", "price_inr": 10, "eta_hours": 1, "submitted_at": _at(0).isoformat()}]
    score_bids(bids)
    assert set(bids[0]) == {"supplier_id", "price_inr", "eta_hours", "submitted_at"}


# --------------------------------------------------------------------------- #
# Closing rules
# --------------------------------------------------------------------------- #
def test_closing_with_no_bids_leaves_request_open(store, rid):
    result = close_auction(store, rid, _at(60))
    assert result["status"] == "no_bids"
    assert result["winner"] is None
    assert store.get("requests", rid)["status"] == "open"
    assert store.get("requests", rid)["assigned_supplier_id"] is None


def test_no_bids_then_new_auction_still_works(store, rid):
    close_auction(store, rid, _at(60))
    submit_bid(store, rid, "S-001", 100, 2, _at(61))
    result = close_auction(store, rid, _at(82))
    assert result["status"] == "awarded" and result["winner"] == "S-001"


def test_award_holds_winner_and_rejects_losing_bids(store, rid):
    submit_bid(store, rid, "S-001", 100, 10, _at(0))
    submit_bid(store, rid, "S-002", 120, 2, _at(1))
    close_auction(store, rid, _at(21))
    req = store.get("requests", rid)
    assert req["status"] == "held"
    assert req["hold_expires_at"] is not None
    offers = {o["supplier_id"]: o for o in store.list("offers", request_id=rid)}
    assert offers["S-002"]["state"] == "held"
    assert offers["S-001"]["state"] == "rejected"


def test_repeated_close_is_idempotent(store, rid):
    submit_bid(store, rid, "S-001", 100, 2, _at(0))
    first = close_auction(store, rid, _at(21))
    second = close_auction(store, rid, _at(30))
    assert second["status"] == "awarded"
    assert second["winner"] == first["winner"]
    assert store.get("requests", rid)["status"] == "held"


def test_bid_after_award_is_refused(store, rid):
    submit_bid(store, rid, "S-001", 100, 2, _at(0))
    close_auction(store, rid, _at(21))
    with pytest.raises(AuctionError):
        submit_bid(store, rid, "S-002", 50, 1, _at(22))


def test_bid_rebid_replaces_earlier_bid(store, rid):
    submit_bid(store, rid, "S-001", 300, 9, _at(0))
    submit_bid(store, rid, "S-001", 100, 2, _at(2))
    bids = [o for o in store.list("offers", request_id=rid) if o.get("source") == "auction"]
    assert len(bids) == 1 and bids[0]["price_inr"] == 100


# --------------------------------------------------------------------------- #
# Bid validation edge cases
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("price", [0, -5, float("nan"), float("inf"), None, True, "abc"])
def test_invalid_price_rejected(store, rid, price):
    with pytest.raises(AuctionError) as info:
        submit_bid(store, rid, "S-001", price, 2, _at(0))
    assert info.value.status == 422


@pytest.mark.parametrize("eta", [-1, float("nan"), 10_000])
def test_invalid_eta_rejected(store, rid, eta):
    with pytest.raises(AuctionError):
        submit_bid(store, rid, "S-001", 100, eta, _at(0))


def test_zero_eta_is_allowed(store, rid):
    submit_bid(store, rid, "S-001", 100, 0, _at(0))
    assert close_auction(store, rid, _at(21))["winner"] == "S-001"


def test_unknown_request_supplier_and_far_supplier(store, rid):
    with pytest.raises(AuctionError) as info:
        submit_bid(store, "R-missing", "S-001", 100, 2, _at(0))
    assert info.value.status == 404
    with pytest.raises(AuctionError) as info:
        submit_bid(store, rid, "S-404", 100, 2, _at(0))
    assert info.value.status == 404
    with pytest.raises(AuctionError) as info:
        submit_bid(store, rid, "S-FAR", 100, 2, _at(0))
    assert info.value.code == "supplier_out_of_range"


def test_excluded_supplier_cannot_bid(store, rid):
    req = store.get("requests", rid)
    req["excluded_supplier_ids"] = ["S-001"]
    store.put("requests", rid, req)
    with pytest.raises(AuctionError) as info:
        submit_bid(store, rid, "S-001", 100, 2, _at(0))
    assert info.value.code == "supplier_excluded"


def test_bid_on_held_request_is_refused(store, rid):
    submit_bid(store, rid, "S-001", 100, 2, _at(0))
    close_auction(store, rid, _at(21))
    assert store.get("requests", rid)["status"] == "held"
    with pytest.raises(AuctionError) as info:
        submit_bid(store, rid, "S-002", 100, 2, _at(22))
    assert info.value.code == "request_not_open"


def test_bad_request_id_is_rejected(store):
    with pytest.raises(AuctionError):
        close_auction(store, "../etc", _at(0))


def test_naive_datetime_is_treated_as_utc(store, rid):
    naive = datetime(2026, 12, 18, 9, 0)
    submit_bid(store, rid, "S-001", 100, 2, naive)
    with pytest.raises(BidWindowClosed):
        submit_bid(store, rid, "S-002", 100, 2, naive + timedelta(minutes=20))


# --------------------------------------------------------------------------- #
# Randomised property test: award is always the argmax under the tie-break key
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("seed", range(15))
def test_random_auctions_pick_the_best_scored_bid(seed):
    rng = random.Random(seed)
    s = InMemoryStore()
    s.put("factories", dict(FACTORY))
    n = rng.randint(1, 12)
    for i in range(n):
        s.put("suppliers", _supplier(f"S-{i:03d}", lat=18.70 + rng.random() * 0.1,
                                     lng=73.80 + rng.random() * 0.1,
                                     reliability=round(rng.random(), 3),
                                     verified=rng.random() < 0.8))
    req = workflow.create_request(s, "F-001", "gasket", 1, "line_down", f"prop-{seed}", T0)
    for i in range(n):
        if rng.random() < 0.85:
            submit_bid(s, req["id"], f"S-{i:03d}", round(rng.uniform(10, 500), 2),
                       round(rng.uniform(0.5, 30), 2), _at(rng.uniform(0, 19)))
    bids = [o for o in s.list("offers", request_id=req["id"]) if o.get("source") == "auction"]
    if not bids:
        assert close_auction(s, req["id"], _at(60))["status"] == "no_bids"
        return
    expected = score_bids([
        {"supplier_id": b["supplier_id"], "price_inr": b["price_inr"], "eta_hours": b["eta_hours"],
         "reliability_score": b["reliability_score"], "submitted_at": b["submitted_at"]}
        for b in bids
    ])[0]["supplier_id"]
    result = close_auction(s, req["id"], _at(60))
    assert result["winner"] == expected
    assert s.get("requests", req["id"])["assigned_supplier_id"] == expected


# --------------------------------------------------------------------------- #
# HTTP router
# --------------------------------------------------------------------------- #
@pytest.fixture
def client(store, monkeypatch):
    monkeypatch.setattr(auction, "get_store", lambda: store)
    app = FastAPI()
    app.include_router(auction.router)
    with TestClient(app) as c:
        yield c


def test_router_bid_and_close_flow(client, store, rid):
    res = client.post(f"/api/v1/features/auction/{rid}/bids",
                      json={"supplier_id": "S-001", "price_inr": 250, "eta_hours": 3})
    assert res.status_code == 201, res.text
    assert res.json()["bid"]["supplier_id"] == "S-001"
    early = client.post(f"/api/v1/features/auction/{rid}/close")
    assert early.status_code == 409
    assert early.json()["error"]["code"] == "window_open"


def test_router_close_with_no_bids_keeps_request_open(client, store, rid):
    res = client.post(f"/api/v1/features/auction/{rid}/close")
    assert res.status_code == 200
    assert res.json()["status"] == "no_bids"
    assert store.get("requests", rid)["status"] == "open"


def test_router_unknown_request_and_extra_fields(client):
    res = client.post("/api/v1/features/auction/R-nope/bids",
                      json={"supplier_id": "S-001", "price_inr": 1, "eta_hours": 1})
    assert res.status_code == 404
    assert res.json()["error"]["code"] == "request_not_found"
    res = client.post("/api/v1/features/auction/R-nope/bids",
                      json={"supplier_id": "S-001", "price_inr": 1, "eta_hours": 1, "x": 1})
    assert res.status_code == 422


def test_router_rejects_bad_window_minutes(client, rid):
    res = client.post(f"/api/v1/features/auction/{rid}/bids",
                      json={"supplier_id": "S-001", "price_inr": 1, "eta_hours": 1, "window_minutes": 0})
    assert res.status_code == 422
