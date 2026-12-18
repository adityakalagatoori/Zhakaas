"""Consolidated Pickup Planner: nearest-neighbour + 2-opt tour, saving, determinism, HTTP shape."""

from __future__ import annotations

import random

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src import ranking
from backend.src.features import pickup_route as pr

FACTORY = (18.76, 73.86)  # MIDC Chakan, same anchor as the ranking self-test


def _stop(sid, lat, lng, kind="dealer", dispatch=0.0):
    return {"supplier_id": sid, "lat": lat, "lng": lng, "kind": kind, "dispatch_hours": dispatch}


def _random_stops(rng: random.Random, n: int) -> list[dict]:
    stops = []
    for k in range(n):
        lat = FACTORY[0] + rng.uniform(-0.35, 0.35)
        lng = FACTORY[1] + rng.uniform(-0.35, 0.35)
        stops.append(_stop(f"S-{k:03d}", round(lat, 5), round(lng, 5)))
    return stops


def _nn_only_cost(stops: list[dict]) -> float:
    """Tour cost (hours) of the nearest-neighbour order, computed independently of plan_route."""
    pts = [FACTORY] + [(s["lat"], s["lng"]) for s in sorted(stops, key=lambda s: s["supplier_id"])]
    n = len(pts) - 1
    cost = [[ranking.estimate_eta_hours(ranking.haversine_km(*pts[i], *pts[j]), "factory", 0)
             for j in range(n + 1)] for i in range(n + 1)]
    order = pr._nearest_neighbour(cost, n)
    return pr._tour_cost(order, cost)


# --------------------------------------------------------------------------- #
# Edge cases: empty, single, invalid input
# --------------------------------------------------------------------------- #
def test_empty_stop_list_returns_just_the_factory():
    out = pr.plan_route(FACTORY, [])
    assert out["order"] == []
    assert out["stops"] == []
    assert out["total_km"] == 0.0
    assert out["total_minutes"] == 0.0
    assert out["saving_km"] == 0.0
    assert out["saving_pct"] == 0.0
    assert out["skipped"] == []
    assert out["factory"] == {"lat": FACTORY[0], "lng": FACTORY[1]}


def test_one_stop_is_a_round_trip():
    stop = _stop("S-1", 18.80, 73.90)
    out = pr.plan_route(FACTORY, [stop])
    d = ranking.haversine_km(*FACTORY, 18.80, 73.90)
    assert out["order"] == ["S-1"]
    assert len(out["stops"]) == 1
    assert out["stops"][0]["leg_km"] == pytest.approx(d, abs=0.01)
    assert out["return_leg_km"] == pytest.approx(d, abs=0.01)
    assert out["total_km"] == pytest.approx(2 * d, abs=0.02)
    # One stop: consolidated trip equals the separate trip, so no saving.
    assert out["saving_km"] == pytest.approx(0.0, abs=0.02)
    assert out["separate_trips_km"] == pytest.approx(out["total_km"], abs=0.02)


def test_invalid_factory_is_rejected():
    with pytest.raises(ValueError):
        pr.plan_route((0, 0), [_stop("S-1", 18.8, 73.9)])
    with pytest.raises(ValueError):
        pr.plan_route((None, 73.8), [])


def test_invalid_stop_location_is_skipped_and_reported():
    stops = [
        _stop("S-1", 18.80, 73.90),
        _stop("S-2", 0, 0),          # placeholder ledger value
        _stop("S-3", None, 73.9),    # missing latitude
        _stop("S-4", 95.0, 73.9),    # out of range
    ]
    out = pr.plan_route(FACTORY, stops)
    assert out["order"] == ["S-1"]
    assert sorted(s["supplier_id"] for s in out["skipped"]) == ["S-2", "S-3", "S-4"]


def test_duplicate_supplier_id_is_rejected():
    with pytest.raises(ValueError):
        pr.plan_route(FACTORY, [_stop("S-1", 18.8, 73.9), _stop("S-1", 18.7, 73.8)])


def test_too_many_stops_is_rejected():
    rng = random.Random(1)
    with pytest.raises(ValueError):
        pr.plan_route(FACTORY, _random_stops(rng, pr.MAX_STOPS + 1))


# --------------------------------------------------------------------------- #
# Optimisation guarantees
# --------------------------------------------------------------------------- #
def test_two_opt_never_longer_than_nearest_neighbour_randomised():
    improved_any = False
    for seed in range(60):
        rng = random.Random(seed)
        stops = _random_stops(rng, rng.randint(2, 18))
        out = pr.plan_route(FACTORY, stops)
        assert out["two_opt_hours"] <= out["nearest_neighbour_hours"] + 1e-9, seed
        if out["two_opt_hours"] < out["nearest_neighbour_hours"] - 1e-9:
            improved_any = True
    # The generator must exercise a case where 2-opt actually changes the tour.
    assert improved_any


def test_result_is_a_permutation_of_the_valid_stops():
    rng = random.Random(7)
    stops = _random_stops(rng, 12)
    out = pr.plan_route(FACTORY, stops)
    assert sorted(out["order"]) == sorted(s["supplier_id"] for s in stops)
    assert len(out["stops"]) == len(stops)


def test_nearest_neighbour_fallback_matches_independent_computation():
    rng = random.Random(11)
    stops = _random_stops(rng, 9)
    out = pr.plan_route(FACTORY, stops)
    assert out["nearest_neighbour_hours"] == pytest.approx(_nn_only_cost(stops), abs=1e-4)


def test_saving_is_never_negative_versus_separate_trips():
    # Triangle inequality: any closed tour through all stops is at most the sum of round trips.
    for seed in range(40):
        rng = random.Random(100 + seed)
        out = pr.plan_route(FACTORY, _random_stops(rng, rng.randint(1, 15)))
        assert out["saving_km"] >= -0.02, seed
        assert out["total_km"] <= out["separate_trips_km"] + 0.02, seed


def test_leg_cumulative_km_matches_total():
    rng = random.Random(3)
    out = pr.plan_route(FACTORY, _random_stops(rng, 6))
    last_cum = out["stops"][-1]["cumulative_km"]
    assert last_cum + out["return_leg_km"] == pytest.approx(out["total_km"], abs=0.05)


def test_dispatch_time_is_added_once_per_stop():
    stops = [_stop("S-1", 18.80, 73.90, kind="dealer", dispatch=2.0),
             _stop("S-2", 18.70, 73.80, kind="repair_shop", dispatch=1.0)]
    out = pr.plan_route(FACTORY, stops)
    # dealer: 2 h; repair_shop: 1 h * 1.5 = 1.5 h  -> 210 minutes total dispatch
    assert out["dispatch_minutes"] == pytest.approx(210.0, abs=0.1)
    assert out["total_minutes"] == pytest.approx(out["travel_minutes"] + 210.0, abs=0.2)


def test_minutes_use_the_shared_eta_speed_rule():
    stops = [_stop("S-1", 18.80, 73.90)]
    out = pr.plan_route(FACTORY, stops)
    d = out["stops"][0]["leg_km"]
    expected_hours = ranking.estimate_eta_hours(d, "factory", 0)
    assert out["stops"][0]["leg_minutes"] == pytest.approx(expected_hours * 60, abs=0.1)


# --------------------------------------------------------------------------- #
# Determinism and input order
# --------------------------------------------------------------------------- #
def test_results_are_deterministic():
    rng = random.Random(42)
    stops = _random_stops(rng, 14)
    assert pr.plan_route(FACTORY, stops) == pr.plan_route(FACTORY, stops)


def test_result_does_not_depend_on_input_order():
    rng = random.Random(9)
    stops = _random_stops(rng, 10)
    shuffled = list(stops)
    random.Random(1).shuffle(shuffled)
    assert pr.plan_route(FACTORY, stops) == pr.plan_route(FACTORY, shuffled)


def test_input_dicts_are_not_mutated():
    stops = [_stop("S-2", 18.7, 73.8), _stop("S-1", 18.8, 73.9)]
    snapshot = [dict(s) for s in stops]
    pr.plan_route(FACTORY, stops)
    assert stops == snapshot


# --------------------------------------------------------------------------- #
# HTTP surface
# --------------------------------------------------------------------------- #
@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(pr.router)
    return TestClient(app)


def test_post_plan_empty_stops_returns_factory_only(client):
    res = client.post("/api/v1/features/route/plan",
                      json={"factory": {"lat": FACTORY[0], "lng": FACTORY[1]}, "stops": []})
    assert res.status_code == 200
    body = res.json()
    assert body["order"] == [] and body["total_km"] == 0.0
    assert body["factory"]["lat"] == FACTORY[0]


def test_post_plan_missing_stops_defaults_to_empty(client):
    res = client.post("/api/v1/features/route/plan", json={"factory": {"lat": 18.7, "lng": 73.8}})
    assert res.status_code == 200
    assert res.json()["order"] == []


def test_post_plan_returns_order_and_saving(client):
    payload = {
        "factory": {"lat": FACTORY[0], "lng": FACTORY[1]},
        "stops": [
            {"supplier_id": "S-A", "lat": 18.80, "lng": 73.90},
            {"supplier_id": "S-B", "lat": 18.70, "lng": 73.80, "kind": "repair_shop", "dispatch_hours": 1},
            {"supplier_id": "S-C", "lat": 18.77, "lng": 73.87},
        ],
    }
    res = client.post("/api/v1/features/route/plan", json=payload)
    assert res.status_code == 200
    body = res.json()
    assert sorted(body["order"]) == ["S-A", "S-B", "S-C"]
    assert body["saving_km"] >= 0
    assert "separate_trips_minutes" in body and "saving_minutes" in body


def test_post_plan_rejects_bad_factory_with_422(client):
    res = client.post("/api/v1/features/route/plan", json={"factory": {"lat": 0, "lng": 0}, "stops": []})
    assert res.status_code == 422


def test_post_plan_rejects_duplicate_ids_with_422(client):
    payload = {"factory": {"lat": FACTORY[0], "lng": FACTORY[1]},
               "stops": [{"supplier_id": "S-1", "lat": 18.8, "lng": 73.9},
                         {"supplier_id": "S-1", "lat": 18.7, "lng": 73.8}]}
    assert client.post("/api/v1/features/route/plan", json=payload).status_code == 422


def test_post_plan_rejects_unknown_fields_with_422(client):
    payload = {"factory": {"lat": FACTORY[0], "lng": FACTORY[1]}, "stops": [], "extra": 1}
    assert client.post("/api/v1/features/route/plan", json=payload).status_code == 422
