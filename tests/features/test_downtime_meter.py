"""Downtime Cost Meter: pure cost model, median restock, and HTTP behaviour (InMemoryStore)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src.features import downtime_meter as dm
from backend.src.store import InMemoryStore

NOW = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)
P = "/api/v1/features/downtime"


def iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------- pure model

def test_cost_so_far_is_elapsed_times_rate():
    m = dm.compute_meter(1200.0, NOW - timedelta(hours=2, minutes=30), NOW, restock_hours=10)
    assert m["elapsed_hours"] == 2.5
    assert m["cost_so_far_inr"] == 3000.0


def test_cost_per_minute():
    m = dm.compute_meter(600.0, NOW, NOW, restock_hours=1)
    assert m["cost_per_minute_inr"] == 10.0


def test_projected_uses_median_when_it_exceeds_elapsed():
    m = dm.compute_meter(1000.0, NOW - timedelta(hours=1), NOW, restock_hours=8)
    assert m["projected_hours"] == 8.0
    assert m["projected_cost_inr"] == 8000.0


def test_projected_floors_at_elapsed_when_restock_already_passed():
    m = dm.compute_meter(1000.0, NOW - timedelta(hours=10), NOW, restock_hours=8)
    assert m["projected_hours"] == 10.0
    assert m["projected_cost_inr"] == 10000.0


def test_saving_when_part_arrives_within_target_window():
    m = dm.compute_meter(1000.0, NOW, NOW, restock_hours=8, target_hours=4)
    assert m["target_cost_inr"] == 4000.0
    assert m["saving_inr"] == 4000.0


def test_saving_never_negative_when_target_already_missed():
    m = dm.compute_meter(1000.0, NOW - timedelta(hours=6), NOW, restock_hours=8, target_hours=4)
    # elapsed 6h > target 4h: the target cannot save anything
    assert m["target_cost_inr"] == 6000.0
    assert m["saving_inr"] == 2000.0  # projected 8h vs target 6h
    m2 = dm.compute_meter(1000.0, NOW - timedelta(hours=9), NOW, restock_hours=8, target_hours=4)
    assert m2["saving_inr"] == 0.0


def test_saving_zero_when_median_faster_than_target():
    m = dm.compute_meter(1000.0, NOW, NOW, restock_hours=2, target_hours=4)
    assert m["saving_inr"] == 0.0


def test_no_stop_time_reads_zero_and_not_running():
    m = dm.compute_meter(1000.0, None, NOW, restock_hours=8)
    assert m["cost_so_far_inr"] == 0.0
    assert m["running"] is False
    assert m["projected_cost_inr"] == 8000.0


def test_future_stop_clamps_elapsed_to_zero_in_pure_model():
    m = dm.compute_meter(1000.0, NOW + timedelta(hours=1), NOW, restock_hours=0)
    assert m["elapsed_hours"] == 0.0


def test_zero_rate_gives_zero_money():
    m = dm.compute_meter(0.0, NOW - timedelta(hours=5), NOW, restock_hours=72)
    assert m["cost_so_far_inr"] == 0.0 and m["projected_cost_inr"] == 0.0 and m["saving_inr"] == 0.0


def test_negative_rate_rejected():
    with pytest.raises(dm.MeterError) as exc:
        dm.compute_meter(-1.0, NOW, NOW, restock_hours=1)
    assert exc.value.field == "downtime_cost_per_hour_inr"


def test_negative_hours_rejected():
    with pytest.raises(dm.MeterError):
        dm.compute_meter(1.0, NOW, NOW, restock_hours=-1)


def test_large_values_stay_finite_and_rounded():
    m = dm.compute_meter(9_999_999.99, NOW - timedelta(days=30), NOW, restock_hours=72)
    assert m["cost_so_far_inr"] == round(720 * 9_999_999.99, 2)


# ---------------------------------------------------------------- parsing

@pytest.mark.parametrize("raw, ok", [
    ("2026-12-18T08:00:00Z", True),
    ("2026-12-18T08:00:00+05:30", True),
    ("2026-12-18T08:00:00", True),       # naive treated as UTC
    ("2026-12-18", True),
    ("", False),
    ("yesterday", False),
    ("2026-13-40T00:00:00Z", False),
    (None, False),
    (12345, False),
])
def test_parse_ts(raw, ok):
    assert (dm.parse_ts(raw) is not None) is ok


def test_parse_ts_offset_is_normalised():
    assert dm.parse_ts("2026-12-18T08:00:00+05:30") == datetime(2026, 12, 18, 2, 30, tzinfo=timezone.utc)


# ---------------------------------------------------------------- median restock

def _req(i, created, delivered_at=None, status="delivered", history=True):
    doc = {"id": f"R-{i:03d}", "status": status, "created_at": iso(created), "updated_at": iso(created)}
    if delivered_at is not None:
        doc["updated_at"] = iso(delivered_at)
        if history:
            doc["history"] = [{"to": "delivered", "at": iso(delivered_at)}]
    return doc


def test_median_falls_back_to_baseline_without_history():
    st = InMemoryStore()
    hours, source = dm.median_delivery_hours(st)
    assert (hours, source) == (dm.BASELINE_WAIT_HOURS, "baseline")


def test_median_uses_delivered_requests_only():
    st = InMemoryStore()
    base = NOW - timedelta(days=10)
    st.create("requests", _req(1, base, base + timedelta(hours=2)))
    st.create("requests", _req(2, base, base + timedelta(hours=4)))
    st.create("requests", _req(3, base, base + timedelta(hours=10)))
    st.create("requests", _req(4, base, None, status="open"))           # ignored
    st.create("requests", _req(5, base, base + timedelta(hours=99), status="cancelled"))  # ignored
    hours, source = dm.median_delivery_hours(st)
    assert (hours, source) == (4.0, "history")


def test_median_uses_updated_at_when_history_missing_and_closed_counts():
    st = InMemoryStore()
    base = NOW - timedelta(days=3)
    st.create("requests", _req(1, base, base + timedelta(hours=6), status="closed", history=False))
    hours, _ = dm.median_delivery_hours(st)
    assert hours == 6.0


def test_request_with_bad_timestamps_is_skipped():
    st = InMemoryStore()
    st.create("requests", {"id": "R-bad", "status": "delivered", "created_at": "nope"})
    assert dm.median_delivery_hours(st) == (dm.BASELINE_WAIT_HOURS, "baseline")


# ---------------------------------------------------------------- HTTP

@pytest.fixture
def store():
    st = InMemoryStore()
    st.create("clusters", {"id": "C-001", "name": "MIDC Test", "city": "Pune", "lat": 18.76, "lng": 73.86})
    st.create("factories", {
        "id": "F-001", "name": "Buyer One", "cluster_id": "C-001", "lat": 18.74, "lng": 73.85,
        "nic_code": "29100", "downtime_cost_per_hour_inr": 1000.0,
    })
    st.create("factories", {
        "id": "F-002", "name": "Stopped Line", "cluster_id": "C-001", "lat": 18.74, "lng": 73.85,
        "nic_code": "29100", "downtime_cost_per_hour_inr": 2500.0,
        "line_stopped_at": iso(NOW - timedelta(hours=3)),
    })
    return st


@pytest.fixture
def client(store, monkeypatch):
    monkeypatch.setattr(dm, "_now", lambda: NOW)
    app = FastAPI()
    app.include_router(dm.router)
    app.dependency_overrides[dm.get_meter_store] = lambda: store
    with TestClient(app) as c:
        yield c


def test_router_prefix():
    assert dm.router.prefix == "/api/v1/features/downtime"


def test_get_with_stopped_at(client):
    r = client.get(f"{P}/F-001", params={"stopped_at": iso(NOW - timedelta(hours=2))})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["factory_id"] == "F-001"
    assert body["stopped_at_source"] == "query"
    assert body["cost_so_far_inr"] == 2000.0
    assert body["cost_per_minute_inr"] == round(1000 / 60, 4)
    assert body["restock_source"] == "baseline"
    assert body["projected_cost_inr"] == 72000.0
    assert body["saving_inr"] == 68000.0  # 72h projected vs 4h target


def test_query_overrides_factory_line_stopped_at(client):
    r = client.get(f"{P}/F-002", params={"stopped_at": iso(NOW - timedelta(hours=1))})
    assert r.json()["stopped_at_source"] == "query"
    assert r.json()["cost_so_far_inr"] == 2500.0


def test_factory_line_stopped_at_used_when_no_query(client):
    body = client.get(f"{P}/F-002").json()
    assert body["stopped_at_source"] == "factory"
    assert body["cost_so_far_inr"] == 7500.0


def test_no_stop_time_anywhere(client):
    body = client.get(f"{P}/F-001").json()
    assert body["stopped_at_source"] == "none"
    assert body["stopped_at"] is None
    assert body["running"] is False
    assert body["cost_so_far_inr"] == 0.0


def test_unknown_factory_is_404_with_contract_shape(client):
    r = client.get(f"{P}/F-999")
    assert r.status_code == 404
    err = r.json()["error"]
    assert err["code"] == "not_found"
    assert set(err) >= {"code", "message", "fields"}


def test_invalid_factory_id_is_404_not_500(client):
    r = client.get(f"{P}/bad%20id!")
    assert r.status_code == 404


def test_bad_stopped_at_is_422(client):
    r = client.get(f"{P}/F-001", params={"stopped_at": "not-a-time"})
    assert r.status_code == 422
    assert "stopped_at" in r.json()["error"]["fields"]


def test_future_stopped_at_is_422(client):
    r = client.get(f"{P}/F-001", params={"stopped_at": iso(NOW + timedelta(hours=1))})
    assert r.status_code == 422


def test_small_clock_skew_tolerated(client):
    r = client.get(f"{P}/F-001", params={"stopped_at": iso(NOW + timedelta(seconds=60))})
    assert r.status_code == 200
    assert r.json()["cost_so_far_inr"] == 0.0


def test_bad_line_stopped_at_on_factory_is_422(store, client):
    store.put("factories", {**store.get("factories", "F-002"), "line_stopped_at": "garbage"})
    r = client.get(f"{P}/F-002")
    assert r.status_code == 422
    assert "line_stopped_at" in r.json()["error"]["fields"]


def test_factory_without_rate_is_422(store, client):
    doc = store.get("factories", "F-001")
    del doc["downtime_cost_per_hour_inr"]
    store.put("factories", doc)
    assert client.get(f"{P}/F-001").status_code == 422


def test_target_hours_query_changes_saving(client):
    stop = iso(NOW - timedelta(hours=1))
    a = client.get(f"{P}/F-001", params={"stopped_at": stop, "target_hours": 2}).json()
    b = client.get(f"{P}/F-001", params={"stopped_at": stop, "target_hours": 6}).json()
    assert a["saving_inr"] > b["saving_inr"]
    assert a["target_cost_inr"] == 2000.0 and b["target_cost_inr"] == 6000.0


@pytest.mark.parametrize("bad", ["-1", "1000", "abc"])
def test_target_hours_bounds(client, bad):
    assert client.get(f"{P}/F-001", params={"target_hours": bad}).status_code == 422


def test_history_drives_projection(client, store):
    base = NOW - timedelta(days=5)
    for i, h in enumerate([3, 5, 7], start=1):
        store.create("requests", _req(i, base, base + timedelta(hours=h)))
    body = client.get(f"{P}/F-001", params={"stopped_at": iso(NOW - timedelta(hours=1))}).json()
    assert body["restock_source"] == "history"
    assert body["restock_hours"] == 5.0
    assert body["projected_cost_inr"] == 5000.0


def test_generated_at_is_pinned(client):
    assert client.get(f"{P}/F-001").json()["generated_at"] == iso(NOW)


def test_synthetic_factories_do_not_crash(client, store):
    """Edge sweep: many stop times and rates must always return a well-formed response."""
    offsets = [0, 1, 59, 3600 * 24 * 40, 1e-3]
    for i, rate in enumerate([0.0, 0.01, 1.0, 1234.5, 5_000_000.0]):
        fid = f"F-S{i:03d}"
        store.create("factories", {
            "id": fid, "name": f"Synth {i}", "cluster_id": "C-001", "lat": 18.7, "lng": 73.8,
            "nic_code": "29100", "downtime_cost_per_hour_inr": rate,
        })
        for off in offsets:
            r = client.get(f"{P}/{fid}", params={"stopped_at": iso(NOW - timedelta(seconds=off))})
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["saving_inr"] >= 0
            assert body["projected_cost_inr"] >= body["cost_so_far_inr"] - 0.01
