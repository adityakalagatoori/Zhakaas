"""Tests for the Pre-Breakdown Alert feature (backend/src/features/telemetry.py).

Covers: stable signal (no alert), sudden drift (alert and draft), single spike (no alert,
persistence rule), draft never auto-confirmed, the synthetic dataset verdicts, and the
HTTP contract. Uses only synthetic data.
"""

from __future__ import annotations

import json
import math
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.src.features import telemetry as tm  # noqa: E402

DATA = ROOT / "data" / "synthetic" / "telemetry.json"
START = datetime(2026, 12, 1, tzinfo=timezone.utc)
F = "F-900"
M = "M-900"


def _ts(i: int) -> datetime:
    return START + timedelta(minutes=5 * i)


def _reading(i: int, vib: float = 0.08, temp: float = 41.0, cur: float = 12.0) -> dict:
    return {"vibration_rms": vib, "temperature_c": temp, "current_a": cur}


def _stable_series(n: int, seed: int = 7) -> list[dict]:
    rng = random.Random(seed)
    return [
        {"vibration_rms": rng.gauss(0.08, 0.0064), "temperature_c": rng.gauss(41.0, 0.6),
         "current_a": rng.gauss(12.0, 0.25)}
        for _ in range(n)
    ]


def _feed(svc: tm.TelemetryService, rows: list[dict], factory: str = F, machine: str = M,
          start: int = 0) -> None:
    for k, row in enumerate(rows):
        svc.ingest(factory, machine, _ts(start + k), row)


def _level(svc: tm.TelemetryService, machine: str = M, factory: str = F) -> str:
    view = [v for v in svc.machines_for(factory) if v["machine_id"] == machine]
    return view[0]["level"]


def _drafts(svc: tm.TelemetryService, factory: str = F) -> list[dict]:
    return svc.drafts_for(factory)


# ---------------------------------------------------------------- detector: core behaviour

def test_stable_signal_gives_no_alert():
    svc = tm.TelemetryService()
    _feed(svc, _stable_series(300))
    assert svc.alerts_for(F) == []
    assert _drafts(svc) == []
    assert _level(svc) == "normal"


def test_sudden_drift_gives_alert_and_draft():
    svc = tm.TelemetryService()
    rows = _stable_series(150) + [
        {"vibration_rms": 0.08 * 1.8 + 0.001 * k, "temperature_c": 41.0, "current_a": 12.0}
        for k in range(40)
    ]
    _feed(svc, rows)
    alerts = svc.alerts_for(F)
    assert len(alerts) == 1
    assert alerts[0]["machine_id"] == M
    assert alerts[0]["channel"] == "vibration_rms"
    assert alerts[0]["level"] == "warning"
    assert alerts[0]["draft_request_id"] is not None
    assert len(_drafts(svc)) == 1


def test_single_spike_gives_no_alert():
    svc = tm.TelemetryService()
    rows = _stable_series(200)
    rows[150] = {"vibration_rms": 0.58, "temperature_c": 49.0, "current_a": 18.0}
    _feed(svc, rows)
    assert svc.alerts_for(F) == []
    assert _drafts(svc) == []
    assert _level(svc) == "normal"


def test_spike_is_visible_as_watch_only_while_it_lasts():
    svc = tm.TelemetryService()
    rows = _stable_series(100)
    rows[99] = {"vibration_rms": 0.6, "temperature_c": 41.0, "current_a": 12.0}
    _feed(svc, rows)
    assert _level(svc) == "watch"
    _feed(svc, _stable_series(5, seed=11), start=100)
    assert _level(svc) == "normal"


def test_two_sample_blip_is_below_persistence():
    svc = tm.TelemetryService()
    rows = _stable_series(120)
    rows[100] = {"vibration_rms": 0.5, "temperature_c": 41.0, "current_a": 12.0}
    rows[101] = {"vibration_rms": 0.5, "temperature_c": 41.0, "current_a": 12.0}
    _feed(svc, rows)
    assert svc.alerts_for(F) == []


def test_warning_requires_exactly_warn_run_consecutive_anomalies():
    svc = tm.TelemetryService()
    _feed(svc, _stable_series(60))
    bad = {"vibration_rms": 0.5, "temperature_c": 41.0, "current_a": 12.0}
    _feed(svc, [bad, bad], start=60)
    assert _level(svc) == "watch"
    _feed(svc, [bad], start=62)
    assert _level(svc) == "warning"


def test_warm_up_never_alerts():
    svc = tm.TelemetryService()
    rows = [{"vibration_rms": 0.08 * (k + 1), "temperature_c": 41.0, "current_a": 12.0}
            for k in range(9)]  # fewer than min_baseline readings, wildly rising
    _feed(svc, rows)
    assert svc.alerts_for(F) == []


def test_constant_signal_does_not_divide_by_zero():
    svc = tm.TelemetryService()
    _feed(svc, [_reading(0)] * 100)
    assert svc.alerts_for(F) == []
    assert all(math.isfinite(v) for v in svc.machines_for(F)[0]["z_by_channel"].values())


def test_anomalies_do_not_pollute_the_baseline():
    svc = tm.TelemetryService()
    _feed(svc, _stable_series(80))
    before = svc.machines_for(F)[0]["baseline"]["vibration_rms"]["reference_mean"]
    drift = [{"vibration_rms": 0.2, "temperature_c": 41.0, "current_a": 12.0}] * 30
    _feed(svc, drift, start=80)
    after = svc.machines_for(F)[0]["baseline"]["vibration_rms"]["reference_mean"]
    assert after == before  # the reference is frozen after warm-up
    assert _level(svc) == "warning"


def test_out_of_order_and_duplicate_readings_are_skipped():
    svc = tm.TelemetryService()
    assert svc.ingest(F, M, _ts(5), _reading(5)) == "accepted"
    assert svc.ingest(F, M, _ts(5), _reading(5)) == "skipped"
    assert svc.ingest(F, M, _ts(3), _reading(3)) == "skipped"
    assert svc.ingest(F, M, _ts(6), _reading(6)) == "accepted"


def test_recovery_resets_episode_and_a_new_drift_opens_a_second_draft():
    svc = tm.TelemetryService()
    base = _stable_series(60)
    hot = [{"vibration_rms": 0.2, "temperature_c": 41.0, "current_a": 12.0}] * 12
    _feed(svc, base + hot + _stable_series(30, seed=3) + hot + _stable_series(10, seed=4), start=0)
    drafts = _drafts(svc)
    assert len(drafts) == 2
    assert drafts[0]["id"] != drafts[1]["id"]
    assert _level(svc) == "normal"
    assert svc.machines_for(F)[0]["draft_request_id"] is None


def test_draft_opens_only_once_per_episode():
    svc = tm.TelemetryService()
    _feed(svc, _stable_series(60))
    _feed(svc, [{"vibration_rms": 0.3, "temperature_c": 41.0, "current_a": 12.0}] * 40, start=60)
    assert len(_drafts(svc)) == 1


# ---------------------------------------------------------------- draft: human in the loop

def test_draft_is_planned_and_not_auto_confirmed():
    svc = tm.TelemetryService()
    _feed(svc, _stable_series(60))
    _feed(svc, [{"vibration_rms": 0.3, "temperature_c": 41.0, "current_a": 12.0}] * 20, start=60)
    (draft,) = _drafts(svc)
    assert draft["urgency"] == "planned"
    assert draft["status"] == "draft"
    assert draft["confirmed"] is False
    assert draft["confirmed_by"] is None
    assert draft["order_placed"] is False
    assert draft["auto_created"] is True
    assert draft["part_query"] in ("bearing", "motor")
    assert svc.get_draft(draft["id"])["status"] == "draft"


def test_confirm_requires_a_named_human_and_moves_draft_to_open():
    svc = tm.TelemetryService()
    _feed(svc, _stable_series(60))
    _feed(svc, [{"vibration_rms": 0.3, "temperature_c": 41.0, "current_a": 12.0}] * 20, start=60)
    (draft,) = _drafts(svc)
    with pytest.raises(tm.TelemetryError) as blank:
        svc.confirm_draft(draft["id"], "   ")
    assert blank.value.status == 422
    done = svc.confirm_draft(draft["id"], "planner.asha")
    assert done["status"] == "open" and done["confirmed"] is True
    assert done["confirmed_by"] == "planner.asha"
    with pytest.raises(tm.TelemetryError) as again:
        svc.confirm_draft(draft["id"], "planner.asha")
    assert again.value.status == 409
    with pytest.raises(tm.TelemetryError) as missing:
        svc.confirm_draft("R-PBA-9999", "planner.asha")
    assert missing.value.status == 404


# ---------------------------------------------------------------- synthetic dataset

@pytest.fixture(scope="module")
def dataset() -> dict:
    with open(DATA, encoding="utf-8") as fh:
        return json.load(fh)


def test_dataset_is_present_and_deterministic_shape(dataset):
    assert dataset["meta"]["seed"] == 7
    assert len(dataset["machines"]) == 10
    assert all(len(m["readings"]) == dataset["meta"]["readings_per_machine"] for m in dataset["machines"])


@pytest.mark.parametrize("scenario", ["stable", "sudden_drift", "single_spike", "gradual_wear",
                                       "heat_step", "intermittent_spike", "double_spike"])
def test_every_scenario_matches_its_expected_verdict(dataset, scenario):  # noqa: C901
    machines = [m for m in dataset["machines"] if m["scenario"] == scenario]
    assert machines, scenario
    for m in machines:
        svc = tm.TelemetryService()
        for k, row in enumerate(m["readings"]):
            ts = datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00"))
            svc.ingest(m["factory_id"], m["machine_id"], ts,
                       {c: row[c] for c in tm.CHANNELS})
        # "alerted" = a warning was raised at any point in the run, not only at the end
        alerted = any(v["warnings_raised"] > 0 for v in svc.machines_for(m["factory_id"]))
        drafted = bool(svc.drafts_for(m["factory_id"]))
        assert alerted == m["expect_alert"], (m["machine_id"], scenario)
        assert drafted == m["expect_draft"], (m["machine_id"], scenario)


def test_heat_step_recovers_to_normal_after_draft(dataset):
    m = next(x for x in dataset["machines"] if x["scenario"] == "heat_step")
    svc = tm.TelemetryService()
    for row in m["readings"]:
        ts = datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00"))
        svc.ingest(m["factory_id"], m["machine_id"], ts, {c: row[c] for c in tm.CHANNELS})
    assert _drafts(svc, m["factory_id"])
    assert _level(svc, m["machine_id"], m["factory_id"]) == "normal"


# ---------------------------------------------------------------- HTTP contract

@pytest.fixture
def client():
    svc = tm.TelemetryService()
    app = FastAPI()
    app.include_router(tm.router)
    app.dependency_overrides[tm.get_service] = lambda: svc
    with TestClient(app) as c:
        c.svc = svc  # type: ignore[attr-defined]
        yield c


def _payload(i: int, vib: float = 0.08, temp: float = 41.0, cur: float = 12.0, machine: str = M) -> dict:
    return {"factory_id": F, "machine_id": machine,
            "timestamp": _ts(i).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "vibration_rms": vib, "temperature_c": temp, "current_a": cur}


def test_post_single_reading_is_accepted(client):
    r = client.post("/api/v1/features/telemetry/readings", json=_payload(0))
    assert r.status_code == 202
    assert r.json()["accepted"] == 1


def test_post_batch_then_get_alerts_end_to_end(client):
    rows = [_payload(i, vib=v) for i, v in enumerate(
        [x["vibration_rms"] for x in _stable_series(60)])]
    rows += [_payload(60 + k, vib=0.2) for k in range(15)]
    r = client.post("/api/v1/features/telemetry/readings", json={"readings": rows})
    assert r.status_code == 202
    body = r.json()
    assert body["accepted"] == len(rows) and body["skipped"] == 0

    alerts = client.get(f"/api/v1/features/telemetry/alerts/{F}").json()
    assert len(alerts["items"]) == 1
    item = alerts["items"][0]
    assert item["machine_id"] == M and item["level"] == "warning"
    assert item["draft_request_id"]
    assert len(item["series"]["vibration_rms"]) <= 60
    assert alerts["machines"][0]["series"]["temperature_c"]


def test_draft_listing_shows_unconfirmed_then_confirm_over_http(client):
    rows = [_payload(i, vib=v) for i, v in enumerate(
        [x["vibration_rms"] for x in _stable_series(60)])]
    rows += [_payload(60 + k, vib=0.2) for k in range(15)]
    client.post("/api/v1/features/telemetry/readings", json={"readings": rows})

    drafts = client.get(f"/api/v1/features/telemetry/drafts/{F}").json()["items"]
    assert len(drafts) == 1 and drafts[0]["status"] == "draft" and drafts[0]["confirmed"] is False

    nope = client.post(f"/api/v1/features/telemetry/drafts/{drafts[0]['id']}/confirm", json={"actor": ""})
    assert nope.status_code == 422
    ok = client.post(f"/api/v1/features/telemetry/drafts/{drafts[0]['id']}/confirm",
                     json={"actor": "planner.asha"})
    assert ok.status_code == 200 and ok.json()["status"] == "open"
    twice = client.post(f"/api/v1/features/telemetry/drafts/{drafts[0]['id']}/confirm",
                        json={"actor": "planner.asha"})
    assert twice.status_code == 409
    assert twice.json()["error"]["code"] == "illegal_transition"


def test_invalid_reading_rejects_whole_batch(client):
    good = _payload(0)
    bad = _payload(1, vib=-1.0)
    r = client.post("/api/v1/features/telemetry/readings", json={"readings": [good, bad]})
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "validation_error"
    assert any(f.get("index") == 1 for f in err["fields"])
    assert client.svc.machines_for(F) == []  # nothing scored, not even the valid row


def test_extra_fields_and_bad_ids_are_rejected(client):
    extra = _payload(0)
    extra["rogue"] = 1
    assert client.post("/api/v1/features/telemetry/readings", json=extra).status_code == 422
    bad_id = _payload(0)
    bad_id["machine_id"] = "M 1; DROP"
    assert client.post("/api/v1/features/telemetry/readings", json=bad_id).status_code == 422
    assert client.get("/api/v1/features/telemetry/alerts/bad%20id").status_code == 422


def test_unknown_factory_returns_empty_list(client):
    r = client.get("/api/v1/features/telemetry/alerts/F-NOPE")
    assert r.status_code == 200
    assert r.json() == {"factory_id": "F-NOPE", "items": [], "machines": []}


def test_non_finite_and_out_of_range_values_are_rejected(client):
    assert client.post("/api/v1/features/telemetry/readings", json=_payload(0, temp=500.0)).status_code == 422
    assert client.post("/api/v1/features/telemetry/readings", json=_payload(0, cur=-3.0)).status_code == 422
    assert client.post("/api/v1/features/telemetry/readings", json={"readings": []}).status_code == 422
