"""Feature routes never store or return a full phone number (CONTRACT.md section 7).

Each feature route that accepts a phone-carrying input is driven through HTTP. Then every file
the JSON store wrote under the runtime directory is read back and scanned for a full 10-digit
Indian mobile, in plain, +91, or dashed form. Feature responses are scanned the same way.
Phones in id fields are refused with a 4xx, so they cannot be written under an id either.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path

import pytest

from _sec import (
    CLUSTER_ID,
    FACTORY_ID,
    FAKE_MOBILE,
    FAKE_MOBILE_DASHED,
    FAKE_MOBILE_INTL,
    PART_ID,
    P,
    PII_VARIANTS,
    SUPPLIER_ID,
    find_plain,
    scan_files,
)

from backend.src.features import telemetry

F = f"{P}/features"
MOBILE_VARIANTS = PII_VARIANTS["mobile"]
# Any Indian mobile: optional +91 or 0 prefix, first digit 6-9, ten digits in total.
MOBILE_RE = re.compile(r"(?<![\d.])(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\d.])")
REQUEST_ID = "R-SEC-AUC-1"
CONSENT = {"X-Consent": "true"}


@pytest.fixture
def open_request(sec_store) -> str:
    """An open request the auction can take bids on (the store is seeded directly)."""
    sec_store.put("requests", {
        "id": REQUEST_ID, "factory_id": FACTORY_ID, "cluster_id": CLUSTER_ID,
        "part_id": PART_ID, "part_query": "bearing 6205", "qty_needed": 2,
        "urgency": "line_down", "status": "open",
        "created_at": datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc).isoformat(),
    })
    return REQUEST_ID


def _no_full_mobile_in(text: str) -> list[str]:
    return [m.group(0) for m in MOBILE_RE.finditer(text)]


def _assert_no_mobile_on_disk(runtime: Path) -> None:
    texts = scan_files(runtime)
    assert texts, "no runtime files were written; scan would be vacuous"
    hits = find_plain(texts, MOBILE_VARIANTS)
    assert not hits, f"full mobile on disk: {hits}"
    for where, text in texts.items():
        found = _no_full_mobile_in(text)
        assert not found, f"phone-like run on disk in {where}: {found}"


def _assert_no_mobile_in_response(resp) -> None:
    text = resp.text
    assert find_plain({"response": text}, MOBILE_VARIANTS) == [], text[:300]
    assert _no_full_mobile_in(text) == [], text[:300]


# ---------------------------------------------------------------- voice orders

@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_voice_parse_masks_phone_in_echoed_draft(sec_client, value):
    resp = sec_client.post(f"{F}/voice/parse", json={"text": f"bearing 6205 2 nos call {value}"})
    assert resp.status_code == 200, resp.text
    _assert_no_mobile_in_response(resp)


# ---------------------------------------------------------------- telemetry

@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_telemetry_actor_is_masked_at_write(value):
    body = telemetry.ConfirmIn(actor=f"shift lead {value}")
    assert find_plain({"actor": body.actor}, MOBILE_VARIANTS) == [], body.actor
    assert _no_full_mobile_in(body.actor) == [], body.actor


@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_telemetry_routes_refuse_phone_as_id(sec_client, value):
    resp = sec_client.post(f"{F}/telemetry/readings", json={
        "factory_id": value, "machine_id": "M-1", "timestamp": "2026-12-18T09:00:00+00:00",
        "vibration_rms": 1.0, "temperature_c": 40.0, "current_a": 10.0})
    assert 400 <= resp.status_code < 500, resp.text[:200]
    _assert_no_mobile_in_response(resp)
    for path in (f"{F}/telemetry/alerts/{value}", f"{F}/telemetry/drafts/{value}"):
        resp = sec_client.get(path)
        assert 400 <= resp.status_code < 500, (path, resp.text[:200])
        _assert_no_mobile_in_response(resp)


# ---------------------------------------------------------------- anomaly

@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_anomaly_check_refuses_phone_as_supplier_id(sec_client, value):
    listing = {"supplier_id": value, "raw_name": "Bearing 6205", "observed_at": "2026-12-18T09:00:00+00:00"}
    resp = sec_client.post(f"{F}/anomaly/check", json={"listing": listing, "peers": []})
    assert 400 <= resp.status_code < 500, resp.text[:200]
    _assert_no_mobile_in_response(resp)


@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_anomaly_check_response_never_echoes_phone(sec_client, value):
    listing = {"supplier_id": SUPPLIER_ID, "raw_name": f"Bearing 6205 call {value}",
               "observed_at": "2026-12-18T09:00:00+00:00", "price_inr": 10.0, "qty": 3}
    resp = sec_client.post(f"{F}/anomaly/check", json={"listing": listing, "peers": []})
    assert resp.status_code == 200, resp.text[:200]
    _assert_no_mobile_in_response(resp)


# ---------------------------------------------------------------- auction (writes offers, audit)

@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_auction_bid_refuses_phone_as_supplier_id(sec_client, open_request, value):
    resp = sec_client.post(f"{F}/auction/{open_request}/bids",
                           json={"supplier_id": value, "price_inr": 900.0, "eta_hours": 4.0})
    assert 400 <= resp.status_code < 500, resp.text[:200]
    _assert_no_mobile_in_response(resp)


def test_auction_writes_and_close_store_no_phone(sec_client, sec_runtime, open_request):
    resp = sec_client.post(f"{F}/auction/{open_request}/bids",
                           json={"supplier_id": SUPPLIER_ID, "price_inr": 900.0, "eta_hours": 4.0})
    assert resp.status_code == 201, resp.text
    _assert_no_mobile_in_response(resp)
    closed = sec_client.post(f"{F}/auction/{open_request}/close")
    assert closed.status_code in (200, 201, 409), closed.text[:200]
    _assert_no_mobile_in_response(closed)
    _assert_no_mobile_on_disk(sec_runtime)


# ---------------------------------------------------------------- mutual aid pool (writes pledges, loans)

@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_pool_refuses_phone_as_factory_id(sec_client, value):
    resp = sec_client.post(f"{F}/pool/pledge",
                           json={"factory_id": value, "part_id": PART_ID, "qty": 1, "on_hand": 5})
    assert 400 <= resp.status_code < 500, resp.text[:200]
    _assert_no_mobile_in_response(resp)
    resp = sec_client.get(f"{F}/pool/{value}")
    assert resp.status_code in (400, 404, 422), resp.text[:200]
    _assert_no_mobile_in_response(resp)


def test_pool_writes_store_no_phone(sec_client, sec_runtime):
    pledge = sec_client.post(f"{F}/pool/pledge",
                             json={"factory_id": FACTORY_ID, "part_id": PART_ID, "qty": 1, "on_hand": 5})
    assert pledge.status_code == 201, pledge.text
    _assert_no_mobile_in_response(pledge)
    borrow = sec_client.post(f"{F}/pool/borrow",
                             json={"factory_id": FACTORY_ID, "part_id": PART_ID, "qty": 1})
    assert borrow.status_code in (201, 409), borrow.text[:200]
    _assert_no_mobile_in_response(borrow)
    pool = sec_client.get(f"{F}/pool/{CLUSTER_ID}")
    assert pool.status_code == 200, pool.text[:200]
    _assert_no_mobile_in_response(pool)
    _assert_no_mobile_on_disk(sec_runtime)


# ---------------------------------------------------------------- pickup route, substitution, trust, downtime, forecast

@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_pickup_plan_refuses_phone_as_supplier_id(sec_client, value):
    body = {"factory": {"lat": 18.74, "lng": 73.85},
            "stops": [{"supplier_id": value, "lat": 18.75, "lng": 73.86, "kind": "dealer"}]}
    resp = sec_client.post(f"{F}/route/plan", json=body)
    assert 400 <= resp.status_code < 500, resp.text[:200]
    _assert_no_mobile_in_response(resp)


@pytest.mark.parametrize("value", MOBILE_VARIANTS)
def test_read_routes_refuse_phone_as_path_id(sec_client, value):
    for path in (f"{F}/substitution/{value}", f"{F}/trust/{value}",
                 f"{F}/downtime/{value}", f"{F}/forecast/{value}"):
        resp = sec_client.get(path)
        assert 400 <= resp.status_code < 500, (path, resp.text[:200])
        _assert_no_mobile_in_response(resp)


def test_read_routes_responses_hold_no_phone(sec_client, sec_runtime):
    for path in (f"{F}/substitution/{PART_ID}", f"{F}/trust/{SUPPLIER_ID}",
                 f"{F}/downtime/{FACTORY_ID}", f"{F}/forecast/{FACTORY_ID}"):
        resp = sec_client.get(path)
        assert resp.status_code in (200, 404), (path, resp.status_code)
        _assert_no_mobile_in_response(resp)
    _assert_no_mobile_on_disk(sec_runtime)


def test_every_feature_write_path_leaves_no_full_mobile_on_disk(sec_client, sec_runtime, open_request):
    """One pass over every feature write, each carrying a full mobile, then a disk scan."""
    sec_client.post(f"{F}/voice/parse", json={"text": f"bearing 6205 {FAKE_MOBILE_INTL}"})
    sec_client.post(f"{F}/anomaly/check", json={"listing": {
        "supplier_id": SUPPLIER_ID, "raw_name": f"bearing {FAKE_MOBILE_DASHED}",
        "observed_at": "2026-12-18T09:00:00+00:00"}, "peers": []})
    sec_client.post(f"{F}/auction/{open_request}/bids",
                    json={"supplier_id": FAKE_MOBILE, "price_inr": 900.0, "eta_hours": 4.0})
    sec_client.post(f"{F}/auction/{open_request}/bids",
                    json={"supplier_id": SUPPLIER_ID, "price_inr": 900.0, "eta_hours": 4.0})
    sec_client.post(f"{F}/auction/{open_request}/close")
    sec_client.post(f"{F}/pool/pledge",
                    json={"factory_id": FACTORY_ID, "part_id": PART_ID, "qty": 1, "on_hand": 5})
    sec_client.post(f"{F}/route/plan", json={
        "factory": {"lat": 18.74, "lng": 73.85},
        "stops": [{"supplier_id": SUPPLIER_ID, "lat": 18.75, "lng": 73.86}]})
    _assert_no_mobile_on_disk(sec_runtime)
