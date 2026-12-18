"""Supplier ranking: distance, ETA, urgency weights, verification, stock quantity, radius."""

from __future__ import annotations

import math

import pytest

from backend.src import ranking

ORIGIN = (18.74, 73.85)  # a point in the Pune MIDC test cluster


def cand(sid, km_offset=0.0, *, kind="dealer", verified=True, reliability=0.7, dispatch=4.0,
         stock=10, lat=None, lng=None, **extra):
    """Build a candidate. Latitude is moved north by `km_offset` km so distance is predictable."""
    if lat is None:
        lat = ORIGIN[0] + km_offset / 111.0
    if lng is None:
        lng = ORIGIN[1]
    base = {
        "supplier_id": sid, "kind": kind, "lat": lat, "lng": lng,
        "reliability_score": reliability, "avg_dispatch_hours": dispatch,
        "verified": verified, "stock_qty": stock,
    }
    base.update(extra)
    return base


def rank(candidates, urgency="line_down", qty=2, radius=ranking.DEFAULT_MAX_RADIUS_KM, origin=ORIGIN):
    return ranking.rank_suppliers(origin, urgency, qty, candidates, max_radius_km=radius)


# --------------------------------------------------------------------- distance and ETA

def test_haversine_zero_and_known_distance():
    assert ranking.haversine_km(18.7, 73.8, 18.7, 73.8) == pytest.approx(0.0, abs=1e-9)
    # one degree of latitude is about 111 km
    assert ranking.haversine_km(18, 73, 19, 73) == pytest.approx(111.2, rel=0.01)


def test_eta_uses_city_speed_within_25km_and_long_speed_beyond():
    assert ranking.estimate_eta_hours(20, "dealer", 0) == pytest.approx(20 / 30, abs=0.01)
    assert ranking.estimate_eta_hours(90, "dealer", 0) == pytest.approx(90 / 45, abs=0.01)


def test_repair_shop_dispatch_is_slower():
    dealer = ranking.estimate_eta_hours(10, "dealer", 4)
    repair = ranking.estimate_eta_hours(10, "repair_shop", 4)
    assert repair > dealer


def test_unknown_distance_gives_infinite_eta():
    assert math.isinf(ranking.estimate_eta_hours(None, "dealer", 4))


def test_zero_dispatch_hours_do_not_break_eta():
    eta = ranking.estimate_eta_hours(12, "factory", 0)
    assert math.isfinite(eta) and eta >= 0


def test_closer_supplier_ranks_first_when_otherwise_equal():
    far = cand("S-far", 15.0)
    near = cand("S-near", 2.0)
    out = rank([far, near], urgency="planned")
    assert [r["supplier_id"] for r in out] == ["S-near", "S-far"]
    assert out[0]["distance_km"] < out[1]["distance_km"]


# --------------------------------------------------------------------- urgency weighting

def test_line_down_prefers_fastest_eta_over_distance():
    # A: 40 km away but with a 2 h dispatch; B: 1 km away but 40 h dispatch.
    slow_close = cand("S-slow", 1.0, dispatch=40.0, reliability=0.9)
    fast_far = cand("S-fast", 40.0, dispatch=2.0, reliability=0.5)
    out = rank([slow_close, fast_far], urgency="line_down")
    assert out[0]["supplier_id"] == "S-fast"


def test_planned_prefers_reliability_over_eta():
    reliable_slow = cand("S-reliable", 10.0, dispatch=20.0, reliability=0.95)
    flaky_fast = cand("S-flaky", 5.0, dispatch=1.0, reliability=0.2)
    out = rank([reliable_slow, flaky_fast], urgency="planned")
    assert out[0]["supplier_id"] == "S-reliable"


def test_unknown_urgency_raises():
    with pytest.raises(ValueError):
        rank([cand("S-1")], urgency="someday")


def test_urgency_weights_each_sum_to_one():
    for weights in ranking.URGENCY_WEIGHTS.values():
        assert sum(weights) == pytest.approx(1.0)


# --------------------------------------------------------------------- verification

def test_unverified_ranks_after_verified_even_if_more_reliable():
    unverified = cand("S-unv", 3.0, verified=False, reliability=0.99)
    verified = cand("S-ver", 3.0, verified=True, reliability=0.6)
    out = rank([unverified, verified])
    assert out[0]["supplier_id"] == "S-ver"
    assert out[0]["score"] > out[1]["score"]


def test_unverified_multiplier_applied():
    a = ranking.score_offer(5, 1.0, 0.7, True, "line_down", True)
    b = ranking.score_offer(5, 1.0, 0.7, False, "line_down", True)
    assert b == pytest.approx(a * ranking.UNVERIFIED_FACTOR, abs=1e-3)


# --------------------------------------------------------------------- quantity and stock

def test_insufficient_stock_is_capped_below_threshold():
    short = cand("S-short", 2.0, stock=1)
    out = rank([short], qty=5)
    assert out[0]["qty_ok"] is False
    assert out[0]["score"] < 0.2


def test_unknown_stock_kept_but_flagged_and_discounted():
    known = cand("S-known", 2.0, stock=10)
    unknown = cand("S-unknown", 2.0, stock=None)
    out = {r["supplier_id"]: r for r in rank([known, unknown], qty=2)}
    assert out["S-unknown"]["stock_unknown"] is True
    assert out["S-known"]["stock_unknown"] is False
    assert out["S-unknown"]["score"] < out["S-known"]["score"]


def test_invalid_qty_raises():
    for bad in (0, -2, "many", None):
        with pytest.raises(ValueError):
            rank([cand("S-1")], qty=bad)


# --------------------------------------------------------------------- radius and location

def test_supplier_beyond_radius_excluded():
    far = cand("S-300", 300.0)
    near = cand("S-5", 5.0)
    out = rank([far, near])
    assert [r["supplier_id"] for r in out] == ["S-5"]


def test_custom_radius_respected():
    out = rank([cand("S-30", 30.0)], radius=20.0)
    assert out == []


def test_missing_or_zero_location_excluded():
    no_loc = dict(cand("S-none", 1.0), lat=None, lng=None)
    zero = dict(cand("S-zero", 1.0), lat=0, lng=0)
    out = rank([no_loc, zero, cand("S-ok", 4.0)])
    assert [r["supplier_id"] for r in out] == ["S-ok"]


def test_invalid_request_point_returns_empty():
    assert rank([cand("S-1", 1.0)], origin=None) == []
    assert rank([cand("S-1", 1.0)], origin=(123, 500)) == []


def test_non_dict_candidates_skipped():
    out = rank([None, "junk", cand("S-1", 1.0)])
    assert [r["supplier_id"] for r in out] == ["S-1"]


def test_empty_candidate_list():
    assert rank([]) == []


# --------------------------------------------------------------------- output contract

def test_output_fields_and_score_range():
    out = rank([cand("S-1", 2.0), cand("S-2", 9.0, verified=False, stock=None)])
    for row in out:
        for key in ("distance_km", "eta_hours", "score", "reasons", "qty_ok", "stock_unknown"):
            assert key in row
        assert 0.0 <= row["score"] <= 1.0
        assert isinstance(row["reasons"], list) and row["reasons"]


def test_results_sorted_best_first():
    cands = [cand(f"S-{i}", float(i * 3), reliability=0.1 * (i % 9 + 1)) for i in range(1, 12)]
    out = rank(cands, urgency="critical")
    scores = [r["score"] for r in out]
    assert scores == sorted(scores, reverse=True)


def test_input_candidates_not_mutated():
    c = cand("S-1", 2.0)
    before = dict(c)
    rank([c])
    assert c == before


def test_score_offer_bounded():
    for urgency in ranking.URGENCY_WEIGHTS:
        s = ranking.score_offer(1e9, 1e9, -5, False, urgency, False)
        assert 0.0 <= s <= 1.0
        s2 = ranking.score_offer(0, 0, 1, True, urgency, True)
        assert 0.0 <= s2 <= 1.0


def test_qty_fail_cap_holds():
    assert ranking.score_offer(0, 0, 1, True, "line_down", False) < 0.2


# --------------------------------------------------------------------- edge cases from edge_cases.json (ranking)

def test_counterfeit_flagged_supplier_never_offered():
    flagged = cand("S-003", 2.0, counterfeit_flagged=True)
    ok = cand("S-001", 3.0)
    ids = [r["supplier_id"] for r in rank([flagged, ok])]
    assert "S-003" not in ids


def test_verified_clean_supplier_in_cluster_is_eligible():
    ids = [r["supplier_id"] for r in rank([cand("S-001", 3.0, counterfeit_flagged=False)])]
    assert ids == ["S-001"]
