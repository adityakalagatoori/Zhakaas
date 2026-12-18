"""Tests for the Demand Forecast and Reorder Advisor (backend/src/features/forecast.py).

Covers: flat forecast for constant demand, upward trend for rising demand, z-scores for the
90/95/99 service levels, safe zero result for empty history, validation errors, and the
route wiring. Uses an InMemoryStore, so nothing touches data/runtime.
"""

from __future__ import annotations

import math
from datetime import date, timedelta
from statistics import NormalDist

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src import store as store_mod
from backend.src.features import forecast as fc

BASE_DAY = date(2026, 6, 1)
FACTORY = "F-900"


# ----- helpers -----

def _req(rid, day_index, qty, part="P-001", factory=FACTORY, status="closed",
         supplier=None):
    day = BASE_DAY + timedelta(days=day_index)
    return {
        "id": rid,
        "factory_id": factory,
        "part_id": part,
        "qty_needed": qty,
        "status": status,
        "created_at": f"{day.isoformat()}T10:00:00Z",
        "updated_at": f"{day.isoformat()}T12:00:00Z",
        "assigned_supplier_id": supplier,
        "history": [],
    }


def _daily(qty_fn, days=fc.HISTORY_DAYS, part="P-001", factory=FACTORY):
    return [_req(f"R-{part}-{i:04d}", i, qty_fn(i), part=part, factory=factory)
            for i in range(days)]


@pytest.fixture
def mem_store(monkeypatch):
    s = store_mod.InMemoryStore()
    monkeypatch.setattr(store_mod, "get_store", lambda: s)
    return s


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(fc.router)
    return TestClient(app)


def _put_requests(mem_store, reqs):
    for r in reqs:
        mem_store.put("requests", r)


# ----- z-scores -----

@pytest.mark.parametrize("level, expected", [(90, 1.2816), (95, 1.6449), (99, 2.3263)])
def test_z_score_matches_service_level(level, expected):
    assert fc.z_score(level) == pytest.approx(expected, abs=1e-4)
    assert fc.z_score(level) == pytest.approx(NormalDist().inv_cdf(level / 100), rel=1e-12)


def test_z_score_rejects_unsupported_levels():
    for bad in (80, 100, 0, 95.5):
        with pytest.raises(ValueError):
            fc.z_score(bad)


def test_higher_service_level_gives_larger_z():
    assert fc.z_score(90) < fc.z_score(95) < fc.z_score(99)


# ----- Holt linear maths -----

def test_holt_constant_demand_gives_flat_forecast():
    out = fc.holt_linear([4.0] * 120, horizon=30)
    assert len(out) == 30
    assert max(out) - min(out) < 1e-9
    assert out[0] == pytest.approx(4.0, abs=1e-9)


def test_holt_rising_series_gives_upward_trend():
    out = fc.holt_linear([float(i) for i in range(1, 121)], horizon=30)
    assert out[-1] > out[0]
    assert all(b >= a for a, b in zip(out, out[1:]))
    assert out[0] == pytest.approx(121, rel=0.02)


def test_holt_falling_series_is_floored_at_zero():
    out = fc.holt_linear([max(0.0, 100 - 5 * i) for i in range(40)], horizon=60)
    assert min(out) >= 0.0


def test_holt_empty_series_returns_zeros():
    assert fc.holt_linear([], horizon=30) == [0.0] * 30


def test_holt_single_point_repeats_value():
    assert fc.holt_linear([7.0], horizon=3) == [7.0, 7.0, 7.0]


def test_holt_rejects_bad_parameters():
    with pytest.raises(ValueError):
        fc.holt_linear([1.0, 2.0], horizon=-1)
    with pytest.raises(ValueError):
        fc.holt_linear([1.0, 2.0], horizon=3, alpha=0)


# ----- endpoint: constant, rising, z-scores, empty history -----

def test_endpoint_constant_demand_flat_forecast(mem_store, client):
    _put_requests(mem_store, _daily(lambda i: 4))
    resp = client.get(f"/api/v1/features/forecast/{FACTORY}")
    assert resp.status_code == 200
    body = resp.json()
    part = body["parts"][0]
    assert part["part_id"] == "P-001"
    daily = part["forecast_daily"]
    assert len(daily) == fc.HORIZON_DAYS
    assert max(daily) - min(daily) < 1e-6
    assert part["forecast_30d"] == pytest.approx(4 * fc.HORIZON_DAYS, rel=1e-3)
    assert part["daily_stdev"] == 0
    assert part["safety_stock"] == 0


def test_endpoint_rising_demand_forecast_trends_up(mem_store, client):
    _put_requests(mem_store, _daily(lambda i: i + 1))
    body = client.get(f"/api/v1/features/forecast/{FACTORY}").json()
    daily = body["parts"][0]["forecast_daily"]
    assert daily[-1] > daily[0]
    assert daily[0] > 0


def test_endpoint_safety_stock_scales_with_z(mem_store, client):
    # Alternating demand gives a non-zero stdev, so safety stock depends on z.
    _put_requests(mem_store, _daily(lambda i: 2 if i % 2 else 10))
    ss = {}
    for level in (90, 95, 99):
        body = client.get(
            f"/api/v1/features/forecast/{FACTORY}",
            params={"service_level": level, "lead_time_days": 9},
        ).json()
        part = body["parts"][0]
        assert body["z_score"] == pytest.approx(fc.z_score(level), abs=1e-4)
        assert part["safety_stock"] == pytest.approx(
            fc.z_score(level) * part["daily_stdev"] * math.sqrt(9), abs=0.02)
        ss[level] = part["safety_stock"]
    assert ss[90] < ss[95] < ss[99]
    assert ss[99] / ss[90] == pytest.approx(fc.z_score(99) / fc.z_score(90), rel=1e-2)


def test_empty_history_returns_safe_zero_result(mem_store, client):
    mem_store.put("factories", {"id": FACTORY, "name": "Empty factory"})
    resp = client.get(f"/api/v1/features/forecast/{FACTORY}")
    assert resp.status_code == 200
    body = resp.json()
    assert body["parts"] == []
    assert body["summary"]["units_to_hold"] == 0
    assert body["summary"]["forecast_30d_units"] == 0
    assert body["summary"]["parts_forecast"] == 0


def test_build_forecast_empty_list_is_safe():
    out = fc.build_forecast(FACTORY, [], as_of=BASE_DAY)
    assert out["parts"] == []
    assert out["summary"]["units_to_hold"] == 0


def test_unknown_factory_is_404(mem_store, client):
    resp = client.get("/api/v1/features/forecast/F-404")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


# ----- validation and edge cases -----

@pytest.mark.parametrize("params", [
    {"service_level": 80},
    {"lead_time_days": 0},
    {"lead_time_days": 91},
    {"on_hand": -1},
    {"as_of": "2026-13-45"},
    {"as_of": "18-12-2026"},
])
def test_invalid_query_params_return_400(mem_store, client, params):
    _put_requests(mem_store, _daily(lambda i: 1))
    resp = client.get(f"/api/v1/features/forecast/{FACTORY}", params=params)
    assert resp.status_code in (400, 422)
    if resp.status_code == 400:
        assert "error" in resp.json()


def test_malformed_factory_id_is_400(client):
    resp = client.get("/api/v1/features/forecast/bad%20id%21")
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_id"


def test_cancelled_requests_are_ignored(mem_store):
    reqs = _daily(lambda i: 3)
    reqs += [_req("R-X-1", 100, 500, status="cancelled")]
    out = fc.build_forecast(FACTORY, reqs, as_of=BASE_DAY + timedelta(days=179))
    assert out["parts"][0]["history_qty"] == pytest.approx(3 * fc.HISTORY_DAYS)


def test_unmatched_requests_are_counted_not_forecast():
    reqs = [_req("R-1", 10, 5, part=None), _req("R-2", 11, 2, part="P-009")]
    out = fc.build_forecast(FACTORY, reqs, as_of=BASE_DAY + timedelta(days=11))
    assert out["summary"]["unmatched_requests"] == 1
    assert out["summary"]["unmatched_qty"] == 5
    assert [p["part_id"] for p in out["parts"]] == ["P-009"]


def test_requests_outside_history_window_are_excluded():
    old = _req("R-OLD", 0, 50)
    recent = _req("R-NEW", 400, 2)
    out = fc.build_forecast(FACTORY, [old, recent], as_of=BASE_DAY + timedelta(days=400))
    assert out["parts"][0]["history_qty"] == pytest.approx(2)


def test_bad_quantities_do_not_break_forecast():
    reqs = [_req("R-a", 1, None), _req("R-b", 2, "abc"), _req("R-c", 3, -4),
            _req("R-d", 4, 6)]
    out = fc.build_forecast(FACTORY, reqs, as_of=BASE_DAY + timedelta(days=10))
    assert out["parts"][0]["history_qty"] == pytest.approx(6)


def test_recommendation_is_well_formed_and_uses_latest_supplier():
    reqs = _daily(lambda i: 5)
    reqs[10] = _req("R-old-sup", 10, 5, supplier="S-001")
    reqs[150] = _req("R-new-sup", 150, 5, supplier="S-007")
    out = fc.build_forecast(FACTORY, reqs, as_of=BASE_DAY + timedelta(days=179),
                            on_hand=0)
    rec = out["parts"][0]["recommendation"]
    assert isinstance(rec["hold_units"], int) and rec["hold_units"] > 0
    assert rec["supplier_id"] == "S-007"
    assert rec["before_date"] == (BASE_DAY + timedelta(days=179)).isoformat()
    assert "Hold" in rec["text"] and "S-007" in rec["text"]


def test_enough_stock_on_hand_means_no_hold():
    reqs = _daily(lambda i: 1)
    out = fc.build_forecast(FACTORY, reqs, as_of=BASE_DAY + timedelta(days=179),
                            on_hand=10_000)
    rec = out["parts"][0]["recommendation"]
    assert rec["hold_units"] == 0
    assert rec["before_date"] is None
    assert out["summary"]["units_to_hold"] == 0


def test_router_mounts_at_contract_prefix():
    paths = {getattr(r, "path", "") for r in fc.router.routes}
    assert "/api/v1/features/forecast/{factory_id}" in paths
