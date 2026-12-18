"""Every labelled case in data/synthetic/edge_cases.json, parametrised by id.

How each case is checked (the file has no UI cases, so none are skipped):
  * text-only matching cases     -> backend.src.matcher on world.json parts; the outcome is
                                    derived as match / spec_mismatch / needs_clarification / no_match
  * stock rows (raw_name, qty)   -> backend.src.ingest.ingest_stock_sheet; outcome derived from
                                    the cleaned row (qty None / 0 / unit mismatch / stored)
  * api_* cases                  -> HTTP calls through fastapi.testclient
  * ranking_* cases              -> backend.src.ranking.rank_suppliers
  * pii_*, empty and too-long text -> POST /api/v1/parts/match
Cases that the implementation does not support at all are still asserted, so they fail.
"""

from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter

from backend.src import api, ingest, matcher, models, ranking, security
from backend.src.store import JsonStore

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "data" / "synthetic" / "edge_cases.json").read_text(encoding="utf-8"))
CASE_IDS = [c["id"] for c in CASES]
P = "/api/v1"
CONFIDENT = 0.8
CATEGORY_WORDS = {"bearing", "belt", "sensor", "valve", "motor", "gearbox", "seal"}
CONSENT = {"X-Consent": "true"}  # docs/API.md: required on POST /requests and POST /stock/import


# ----------------------------------------------------------------- outcome derivation helpers

def text_outcome(text: str, parts: list) -> dict:
    res = matcher.match_text(text, parts)
    if not res:
        return {"outcome": "no_match", "part_id": None}
    part, score, notes = res[0]
    if score <= matcher.SPEC_MISMATCH_CAP and any("mismatch" in n for n in notes):
        return {"outcome": "spec_mismatch", "part_id": None}
    if score < CONFIDENT:
        words = set(matcher.normalize(text).split())
        if words & CATEGORY_WORDS:
            return {"outcome": "needs_clarification", "part_id": None}
        return {"outcome": "no_match", "part_id": None}
    return {"outcome": "match", "part_id": part["id"]}


def _case_time(value):
    """ISO-8601 text from a case input -> aware datetime (None when absent)."""
    if value is None:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def ingest_one(raw_name, qty_raw, *, unit=None, source="sheet", supplier="S-001", extra_rows=(),
               expires_at=None, as_of=None):
    buf = io.StringIO()
    writer = csv.writer(buf)
    header = ["name", "qty", "unit"] + (["expires_at"] if expires_at is not None else [])
    writer.writerow(header)
    row = [raw_name or "", "" if qty_raw is None else qty_raw, unit or ""]
    writer.writerow(row + ([expires_at] if expires_at is not None else []))
    for extra in extra_rows:
        writer.writerow(extra)
    return ingest.ingest_stock_sheet(buf.getvalue(), supplier, source, as_of=_case_time(as_of))


def stock_outcome(result, catalogue, raw_name) -> dict:
    if not result["rows"]:
        return {"outcome": "rejected", "reasons": [r["reason"] for r in result["rejected"]]}
    row = result["rows"][0]
    if row.get("status") == "stale":
        return {"outcome": "stale", "qty": row.get("qty"), "row": row}
    if row.get("qty") is None:
        return {"outcome": "needs_qty_confirmation", "qty": None, "row": row}
    if row["qty"] == 0:
        return {"outcome": "out_of_stock", "qty": 0, "row": row}
    part_match = text_outcome(raw_name, catalogue)
    part = next((p for p in catalogue if p["id"] == part_match.get("part_id")), None)
    count_units = {"nos", "pcs"}  # piece counts are interchangeable; pair, set, kg, m are not
    if part and row.get("unit") and part.get("unit") and row["unit"] != part["unit"] and not (
            row["unit"] in count_units and part["unit"] in count_units):
        return {"outcome": "needs_unit_confirmation", "qty": row["qty"], "unit": row["unit"], "row": row}
    return {"outcome": "match", "qty": row["qty"], "part_id": part_match.get("part_id"), "row": row}


def check_http(resp, expected: dict):
    """Compare status and (when given) error code against an edge-case expectation."""
    assert resp.status_code == expected["http_status"], (
        f"status {resp.status_code} != expected {expected['http_status']}: {resp.text[:200]}")
    if "code" in expected:
        assert resp.json()["error"]["code"] == expected["code"], resp.text[:200]
    if "fields" in expected:
        assert set(expected["fields"]) <= set(resp.json()["error"]["fields"]), resp.text[:200]


def cand_at(sid, km, **kw):
    base = {"supplier_id": sid, "kind": "dealer", "lat": 18.74 + km / 111.0, "lng": 73.85,
            "reliability_score": 0.7, "avg_dispatch_hours": 4.0, "verified": True, "stock_qty": 10}
    base.update(kw)
    return base


# ----------------------------------------------------------------- fixtures for API cases

@pytest.fixture
def client(api_client):
    return api_client


def _create(client, idem_key, factory="F-001", qty=2, text="bearing 6205", urgency="line_down"):
    return client.post(f"{P}/requests",
                       json={"factory_id": factory, "part_query": text, "qty_needed": qty, "urgency": urgency},
                       headers={"Idempotency-Key": idem_key, **CONSENT})


def _post_stock(client, supplier_id="S-001", raw_name="6205 2RS", qty_raw="4"):
    """A supplier posts in-stock listing so the next request auto-matches on create."""
    resp = client.post(f"{P}/stock", json={"supplier_id": supplier_id, "raw_name": raw_name,
                                           "qty_raw": qty_raw, "source": "app"})
    assert resp.status_code == 201, resp.text
    return resp.json()


def _transition(client, rid, to, actor="ops"):
    return client.post(f"{P}/requests/{rid}/transition", json={"to": to, "actor": actor, "note": ""})


# ----------------------------------------------------------------- the test

@pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
def test_edge_case(case, client, catalogue, world, monkeypatch):
    cat = case["category"]
    cid = case["id"]
    inp = case["input"]
    exp = case["expected"]

    # ---------- api_* : HTTP behaviour
    if cat.startswith("api_"):
        return _api_case(cid, inp, exp, client, monkeypatch)

    # ---------- request quantity bounds: HTTP 400 validation_error on qty_needed (not matcher output)
    if cid in ("EC-037", "EC-038"):
        resp = _create(client, f"qty-bound-{cid.lower()}", qty=inp["qty_needed"], text=inp["text"])
        return check_http(resp, exp)

    # ---------- ranking_* : supplier ranking
    if cat.startswith("ranking_"):
        return _ranking_case(cid, inp, exp, world)

    # ---------- PII, empty and too-long free text : rejected by /parts/match
    if cat in ("pii_phone", "pii_aadhaar", "pii_pan", "pii_bank", "empty_input", "too_long"):
        resp = client.post(f"{P}/parts/match", json={"text": inp["text"]})
        if cat.startswith("pii_"):
            # the expected code is "pii_detected"; the rejection itself is what the reason describes
            assert resp.status_code in (400, 422), resp.text
            assert "text" in resp.json()["error"]["fields"]
        check_http(resp, exp)
        return

    # ---------- stock rows (raw_name / qty_raw / source ...)
    if cid == "EC-051":
        # listing expired before the reference time: pass the case's expires_at and as_of
        res = ingest_one(inp["raw_name"], inp["qty_raw"], expires_at=inp.get("expires_at"),
                         as_of=inp.get("as_of"))
        assert stock_outcome(res, catalogue, inp["raw_name"])["outcome"] == exp["outcome"]
        return
    if cid in ("EC-052", "EC-053"):
        body = {"supplier_id": "S-001", "raw_name": inp["raw_name"]}
        if "observed_at" in inp:
            body["observed_at"] = inp["observed_at"]
        if "expires_at" in inp:
            body["expires_at"] = inp["expires_at"]
        return check_http(client.post(f"{P}/stock", json=body), exp)
    if cid == "EC-054":
        res = ingest.ingest_stock_sheet("name,qty,unit\n6205 2RS,4,nos\n6205 2RS,4,nos\n", "S-001", "sheet")
        assert len(res["rows"]) == 1 and res["rows"][0]["qty"] == 4
        assert res["report"]["duplicates_merged"] == 1
        return
    if cid == "EC-055":
        resp = client.post(f"{P}/stock/import", params={"supplier_id": "S-003"},
                           content=b"name,qty\n6205 2RS,4\n",
                           headers={"Content-Type": "text/csv", **CONSENT})
        assert resp.status_code == 200, resp.text
        rows = resp.json()["rows"] if "rows" in resp.json() else []
        assert rows and all(r.get("status") == exp["outcome"] or r.get("quarantined") for r in rows), (
            "supplier S-003 is counterfeit_flagged in world.json but the import stores its listing as normal")
        return
    if cid == "EC-056":
        out = text_outcome(f"{inp['raw_name']} {inp['spec_raw']}", catalogue)
        assert out["outcome"] == exp["outcome"]
        return
    if cid == "EC-060":
        res = ingest_one("", None)
        assert stock_outcome(res, catalogue, "")["outcome"] == "rejected"
        return
    if cid == "EC-061":
        res = ingest_one("", "4")
        assert stock_outcome(res, catalogue, "")["outcome"] == "rejected"
        return
    if cid == "EC-062":
        res = ingest_one(inp["raw_name"], None)
        assert stock_outcome(res, catalogue, inp["raw_name"])["outcome"] == "rejected"
        return
    if cid == "EC-063":
        res = ingest.ingest_stock_sheet("name,qty,unit\n6205 2RS,4,nos\n6205 2RS,9,nos\n", "S-001", "sheet")
        flagged = res["report"]["unit_conflicts"] >= 1 or any("conflict" in n for n in res["rows"][0]["notes"])
        assert flagged, "conflicting quantities (4 vs 9) from one supplier were merged silently"
        return
    if cat == "stock_sms":
        res = ingest.parse_sms(inp["raw_name"], "S-001")
        got = stock_outcome(res, catalogue, inp["raw_name"])
        assert got["outcome"] == exp["outcome"], got
        assert got.get("qty") == exp["qty"], got
        return
    if cat in ("stock_range", "stock_blank_qty", "stock_unit_mixup", "stock_dozen", "stock_box",
               "stock_thousands", "stock_negative", "stock_zero", "stock_approx", "stock_lower_bound",
               "stock_words", "stock_devanagari_digit", "stock_sms", "stock_photo_ocr", "stock_ledger",
               "generated_row_spot_check"):
        res = ingest_one(inp["raw_name"], inp.get("qty_raw"), source=inp.get("source", "sheet"))
        got = stock_outcome(res, catalogue, inp["raw_name"])
        assert got["outcome"] == exp["outcome"], got
        if "qty" in exp:
            assert got.get("qty") == exp["qty"], got
        if "part_id" in exp and exp["part_id"]:
            assert got.get("part_id") == exp["part_id"], got
        if exp.get("confidence_penalty"):
            assert got["row"]["confidence"] < 1.0
        if "unit" in exp:
            assert got["row"]["unit"] == exp["unit"]
        return
    # ---------- text-only matching (match_*, no_match, injection, emoji, unicode, digits, hinglish)
    if "text" in inp:
        got = text_outcome(inp["text"], catalogue)
        assert got["outcome"] == exp["outcome"], got
        if exp.get("outcome") == "match":
            assert got["part_id"] == exp["part_id"], got
        return

    raise AssertionError(f"edge case {cid} ({cat}) has no handler")


# ----------------------------------------------------------------- api handlers

def _api_case(cid, inp, exp, client, monkeypatch):
    if cid == "EC-064":
        resp = client.post(f"{P}/requests", headers=CONSENT,
                           json={"factory_id": "F-001", "part_query": "6205",
                                 "qty_needed": 1, "urgency": "planned"})
        return check_http(resp, exp)
    if cid == "EC-065":
        first = _create(client, "same-key-0001")
        second = _create(client, "same-key-0001")
        assert first.status_code == 201
        assert second.status_code == 200
        assert first.json()["id"] == second.json()["id"]
        return
    if cid == "EC-066":
        _create(client, "conflict-key-1", qty=2)
        resp = _create(client, "conflict-key-1", qty=5)
        return check_http(resp, exp)
    if cid == "EC-067":
        rid = _create(client, "illegal-0001").json()["id"]
        return check_http(_transition(client, rid, "delivered"), exp)
    if cid == "EC-068":
        rid = _create(client, "unknown-st-01").json()["id"]
        return check_http(_transition(client, rid, "shipped"), exp)
    if cid == "EC-069":
        rid = _create(client, "cancel-0001").json()["id"]
        assert _transition(client, rid, "cancelled").status_code == 200
        return check_http(_transition(client, rid, "matched"), exp)
    if cid == "EC-070":
        # New requests are auto-matched on create (dispatch.attach_offers); no manual open -> matched.
        _post_stock(client)
        created = _create(client, "hold-exp-001", text="6205 2RS").json()
        rid = created["id"]
        assert created["status"] == "matched", created
        assert _transition(client, rid, "held").status_code == 200
        later = datetime.now(timezone.utc) + timedelta(minutes=31)
        monkeypatch.setattr(api, "_now", lambda: later)
        got = client.get(f"{P}/requests/{rid}").json()
        assert got["status"] == exp["to"]
        return
    if cid == "EC-071":
        # Create first: the request is auto-matched on create, so there is no manual open -> matched step.
        _post_stock(client)
        created = _create(client, "dispfail-0001", text="6205 2RS").json()
        rid = created["id"]
        assert created["status"] == "matched", created
        for step in ("held", "accepted"):
            assert _transition(client, rid, step).status_code == 200
        dispatched = _transition(client, rid, "dispatched")
        assert dispatched.status_code == 200, f"{dispatched.status_code}: {dispatched.text[:160]}"
        failed_supplier = dispatched.json().get("assigned_supplier_id")
        resp = _transition(client, rid, "dispatch_failed")
        assert resp.status_code == 200, f"{resp.status_code}: {resp.text[:160]}"
        assert resp.json()["status"] == "dispatch_failed"
        # Reassign: dispatch_failed -> matched, with the failed supplier excluded from the next offer.
        reassigned = _transition(client, rid, exp["to"])
        assert reassigned.status_code == 200, f"{reassigned.status_code}: {reassigned.text[:160]}"
        assert reassigned.json()["status"] == exp["to"]
        if exp.get("excluded_supplier"):
            assert failed_supplier in reassigned.json().get("excluded_supplier_ids", []), reassigned.json()
        return
    if cid == "EC-072":
        return check_http(_create(client, "nofactory-01", factory=inp["factory_id"]), exp)
    if cid == "EC-073":
        return check_http(client.get(f"{P}/requests/R-9999"), exp)
    if cid == "EC-074":
        body = dict(inp["body"])
        resp = client.post(f"{P}/parts/match", json=body)
        return check_http(resp, exp)
    if cid == "EC-075":
        payload = b'{"text":"' + b"a" * inp["body_bytes"] + b'"}'
        resp = client.post(f"{P}/parts/match", content=payload,
                           headers={"Content-Type": "application/json"})
        return check_http(resp, exp)
    if cid == "EC-076":
        limited = api.create_app(client.store)  # production default limiter
        with TestClient(limited, raise_server_exceptions=False) as c2:
            codes = [c2.get(f"{P}/health").status_code for _ in range(inp["requests_per_minute_same_ip"])]
        assert codes[-1] == exp["http_status"], f"request {len(codes)} got {codes[-1]}"
        return
    if cid == "EC-077":
        rid = _create(client, "actor-miss-01").json()["id"]
        resp = client.post(f"{P}/requests/{rid}/transition", json={"to": inp["to"]})
        return check_http(resp, exp)
    if cid == "EC-078":
        assert security.check_consent({"consent_given": inp["factory"]["consent"],
                                       "consent_version": "v1"}) is False
        return
    if cid == "EC-079":
        adapter = TypeAdapter(models.MaskedPhone)
        with pytest.raises(ValueError):
            adapter.validate_python(inp["contact_phone"])
        return
    if cid == "EC-080":
        masked = security.mask_phone(inp["contact_phone"])
        assert masked.endswith("01")
        assert "98555" not in masked and "9855510001"[:8] not in masked
        return
    raise AssertionError(f"no API handler for {cid}")


# ----------------------------------------------------------------- ranking handlers

def _ranking_case(cid, inp, exp, world):
    origin = (18.74, 73.85)
    if cid == "EC-081":
        out = ranking.rank_suppliers(origin, "planned", 1, [cand_at("S-15", 15), cand_at("S-2", 2)])
        assert out[0]["distance_km"] == pytest.approx(exp["first_km"], abs=0.5)
        return
    if cid == "EC-082":
        slow = cand_at("S-slow", 0.5, avg_dispatch_hours=6.0)
        fast = cand_at("S-fast", 40, avg_dispatch_hours=2.0)
        out = ranking.rank_suppliers(origin, "line_down", 1, [slow, fast])
        assert out[0]["supplier_id"] == "S-fast"
        return
    if cid == "EC-083":
        unv = cand_at("S-unv", 3, verified=False, reliability_score=0.99)
        ver = cand_at("S-ver", 3, verified=True, reliability_score=0.6)
        out = ranking.rank_suppliers(origin, "line_down", 1, [unv, ver])
        assert out[0]["verified"] is True
        return
    if cid == "EC-084":
        flagged = next(s for s in world["suppliers"] if s["id"] == inp["supplier_id"])
        cand = dict(flagged, lat=18.75, lng=73.86, stock_qty=10, reliability_score=0.7)
        out = ranking.rank_suppliers(origin, "line_down", 1, [cand])
        assert (len(out) > 0) is exp["offered"], "counterfeit-flagged supplier S-003 is offered"
        return
    if cid == "EC-085":
        out = ranking.rank_suppliers(origin, "line_down", 1,
                                     [cand_at("S-far", inp["supplier_km_from_factory"])])
        assert out == [] and exp["outcome"] == "no_match"
        return
    if cid == "EC-086":
        out = ranking.rank_suppliers(origin, "line_down", 1,
                                     [cand_at("S-zero", 12, avg_dispatch_hours=0)])
        assert out and out[0]["eta_hours"] >= 0
        return
    if cid == "EC-087":
        ok = next(s for s in world["suppliers"] if s["id"] == inp["supplier_id"])
        cand = dict(ok, lat=18.76, lng=73.87, stock_qty=10, reliability_score=0.7)
        out = ranking.rank_suppliers(origin, "line_down", 1, [cand])
        assert bool(out) is exp["offered"]
        return
    raise AssertionError(f"no ranking handler for {cid}")
