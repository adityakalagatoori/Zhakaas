"""Tests for the Substitution Advisor (backend/src/features/substitution.py).

Uses InMemoryStore only; nothing touches data/runtime.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src import store as store_mod
from backend.src.features import substitution as sub

NOW = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)
FUTURE = "2027-01-31T00:00:00Z"
PAST = "2026-11-01T00:00:00Z"


def _store() -> store_mod.InMemoryStore:
    st = store_mod.InMemoryStore()
    st.put("suppliers", {"id": "S-001", "name": "Jyoti Spares", "cluster_id": "C-001"})
    st.put("suppliers", {"id": "S-002", "name": "Pune Bearing House", "cluster_id": "C-002"})
    return st


def _part(st, pid, category, name, pn, spec):
    return st.put("parts", {
        "id": pid, "canonical_name": name, "part_number": pn,
        "category": category, "aliases": [], "spec": spec, "unit": "nos",
    })


def _stock(st, sid, supplier, part_id, qty, expires=FUTURE):
    doc = {
        "id": sid, "supplier_id": supplier, "part_id": part_id, "raw_name": part_id,
        "qty": qty, "source": "app", "observed_at": "2026-12-17T10:00:00Z", "confidence": 0.9,
    }
    if expires is not None:
        doc["expires_at"] = expires
    return st.put("stock", doc)


def _names(result):
    return [s["part_id"] for s in result["substitutes"]]


def _by_id(result, pid):
    return next(s for s in result["substitutes"] if s["part_id"] == pid)


# 1. Exact part in stock nearby: no substitution needed.
def test_exact_part_in_stock_needs_no_substitute():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205", "6205", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-B2", "bearing", "Deep groove ball bearing 6305", "6305", {"bore_mm": 25, "od_mm": 62, "width_mm": 17})
    _stock(st, "I-1", "S-001", "P-B1", 4)
    _stock(st, "I-2", "S-001", "P-B2", 9)
    res = sub.advise(st, "P-B1", now=NOW)
    assert res["exact_in_stock"] is True
    assert res["needs_substitute"] is False
    assert res["substitutes"] == []
    assert res["exact_stock"]["total_qty"] == 4


# 2. Out of stock: an identical-dimension bearing with a different seal is listed; seal change needs review.
def test_bearing_alternate_same_dimensions_is_checked_when_seal_differs():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205-2RS", "6205-2RS",
          {"bore_mm": 25, "od_mm": 52, "width_mm": 15, "shield": "2RS"})
    _part(st, "P-B2", "bearing", "Deep groove ball bearing 6205-ZZ", "6205-ZZ",
          {"bore_mm": 25, "od_mm": 52, "width_mm": 15, "shield": "ZZ"})
    _part(st, "P-B3", "bearing", "Deep groove ball bearing 6205 open", "6205",
          {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _stock(st, "I-1", "S-001", "P-B2", 6)
    res = sub.advise(st, "P-B1", now=NOW)
    assert res["needs_substitute"] is True
    assert res["exact_in_stock"] is False
    zz = _by_id(res, "P-B2")
    assert zz["risk"] == sub.CHECK
    assert zz["risk_label"] == "Check with engineer"
    assert any("seal/shield" in c for c in zz["checks"])
    assert zz["stock"]["total_qty"] == 6


# 3. Bearing with an exact match on dimensions and seal is labelled safe; bore within tolerance is checked.
def test_safe_and_check_ranking_for_bearings():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205-2RS", "6205-2RS",
          {"bore_mm": 25, "od_mm": 52, "width_mm": 15, "shield": "2RS"})
    _part(st, "P-SAFE", "bearing", "Bearing 6205-2RS SKF", "SKF-6205-2RS",
          {"bore_mm": 25, "od_mm": 52, "width_mm": 15, "shield": "2RS"})
    _part(st, "P-CLOSE", "bearing", "Bearing 6205 bore 25.3", "6205-X",
          {"bore_mm": 25.3, "od_mm": 52, "width_mm": 15, "shield": "2RS"})
    _stock(st, "I-1", "S-001", "P-SAFE", 2)
    _stock(st, "I-2", "S-001", "P-CLOSE", 50)
    res = sub.advise(st, "P-B1", now=NOW)
    assert _names(res) == ["P-SAFE", "P-CLOSE"]  # safe ranks above check, despite lower stock
    safe = _by_id(res, "P-SAFE")
    assert safe["risk"] == sub.SAFE and safe["checks"] == [] and safe["blockers"] == []
    assert any("bore 25 mm identical" == r for r in safe["reasons"])
    close = _by_id(res, "P-CLOSE")
    assert close["risk"] == sub.CHECK
    assert any("within tolerance" in c for c in close["checks"])


# 4. Voltage mismatch: a valve on a different supply voltage must not be substituted.
def test_voltage_mismatch_blocks_valve_substitution():
    st = _store()
    _part(st, "P-V1", "valve", "Solenoid valve 3/2 G1/8 24VDC", "SV-24DC",
          {"ways": "3/2", "port": "G1/8", "voltage": "24VDC", "normal": "NC"})
    _part(st, "P-V2", "valve", "Solenoid valve 3/2 G1/8 230VAC", "SV-230AC",
          {"ways": "3/2", "port": "G1/8", "voltage": "230VAC", "normal": "NC"})
    _part(st, "P-V3", "valve", "Solenoid valve 3/2 G1/8 24VDC alt", "SV-24DC-B",
          {"ways": "3/2", "port": "G1/8", "voltage": "24VDC", "normal": "NC"})
    _stock(st, "I-1", "S-001", "P-V2", 3)
    _stock(st, "I-2", "S-001", "P-V3", 1)
    res = sub.advise(st, "P-V1", now=NOW)
    bad = _by_id(res, "P-V2")
    assert bad["risk"] == sub.BLOCKED
    assert bad["risk_label"] == "Do not substitute"
    assert any("voltage" in b for b in bad["blockers"])
    assert any("supply type" in b for b in bad["blockers"])
    good = _by_id(res, "P-V3")
    assert good["risk"] == sub.SAFE
    # blocked entries rank after the safe one
    assert _names(res).index("P-V3") < _names(res).index("P-V2")


def test_voltage_numeric_outside_five_percent_blocks():
    st = _store()
    _part(st, "P-M1", "motor", "Three phase motor 1 HP", "IM-1HP", {"power_hp": 1, "poles": 2, "phase": 3, "voltage": 415})
    _part(st, "P-M2", "motor", "Three phase motor 1 HP 230V", "IM-1HP-230", {"power_hp": 1, "poles": 2, "phase": 3, "voltage": 230})
    _stock(st, "I-1", "S-001", "P-M2", 2)
    res = sub.advise(st, "P-M1", now=NOW)
    assert _by_id(res, "P-M2")["risk"] == sub.BLOCKED


# 5. Sensor thread mismatch is a hard block; matching thread with same output is safe.
def test_sensor_thread_mismatch_blocks():
    st = _store()
    _part(st, "P-S1", "sensor", "Proximity sensor M8 PNP NO", "PROX-M8",
          {"thread": "M8", "sensing_mm": 2, "output": "PNP", "contact": "NO"})
    _part(st, "P-S2", "sensor", "Proximity sensor M12 PNP NO", "PROX-M12",
          {"thread": "M12", "sensing_mm": 2, "output": "PNP", "contact": "NO"})
    _part(st, "P-S3", "sensor", "Proximity sensor M8 PNP NO alt", "PROX-M8-B",
          {"thread": "M8", "sensing_mm": 2, "output": "PNP", "contact": "NO"})
    _part(st, "P-S4", "sensor", "Proximity sensor M8 NPN NO", "PROX-M8-N",
          {"thread": "M8", "sensing_mm": 2, "output": "NPN", "contact": "NO"})
    _stock(st, "I-1", "S-001", "P-S2", 5)
    _stock(st, "I-2", "S-001", "P-S3", 1)
    _stock(st, "I-3", "S-001", "P-S4", 1)
    res = sub.advise(st, "P-S1", now=NOW)
    assert _by_id(res, "P-S2")["risk"] == sub.BLOCKED
    assert any("thread" in b for b in _by_id(res, "P-S2")["blockers"])
    assert _by_id(res, "P-S3")["risk"] == sub.SAFE
    assert _by_id(res, "P-S4")["risk"] == sub.BLOCKED  # PNP vs NPN output
    assert _names(res)[0] == "P-S3"


# 6. Empty catalogue: the requested part exists but no alternates exist. Result is empty, not an error.
def test_empty_catalogue_returns_no_substitutes():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205", "6205", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    res = sub.advise(st, "P-B1", now=NOW)
    assert res["needs_substitute"] is True
    assert res["substitutes"] == []
    assert res["summary"] == {"candidates": 0, "safe": 0, "check_with_engineer": 0, "do_not_substitute": 0}


def test_completely_empty_store_raises_not_found():
    st = _store()
    with pytest.raises(sub.PartNotFound):
        sub.advise(st, "P-404", now=NOW)


# 7. Stock scope: zero, expired, unknown-supplier and out-of-cluster listings do not count.
def test_stock_scope_excludes_unavailable_listings():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205", "6205", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-A", "bearing", "Bearing 6205 A", "A", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-B", "bearing", "Bearing 6205 B", "B", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-C", "bearing", "Bearing 6205 C", "C", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-D", "bearing", "Bearing 6205 D", "D", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _stock(st, "I-1", "S-001", "P-A", 0)                       # zero quantity
    _stock(st, "I-2", "S-001", "P-B", 3, expires=PAST)          # expired
    _stock(st, "I-3", "S-404", "P-C", 3)                        # unknown supplier
    _stock(st, "I-4", "S-002", "P-D", 3)                        # other cluster
    res = sub.advise(st, "P-B1", now=NOW, cluster_id="C-001")
    assert res["substitutes"] == []
    assert res["scope"]["cluster_id"] == "C-001"
    res_all = sub.advise(st, "P-B1", now=NOW)
    assert _names(res_all) == ["P-D"]                           # cluster filter lifted, only the valid listing remains


def test_cluster_scope_limits_substitutes_and_exact_match():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205", "6205", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-B2", "bearing", "Deep groove ball bearing 6205 alt", "6205-A", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _stock(st, "I-1", "S-002", "P-B1", 2)                       # exact part only in the other cluster
    _stock(st, "I-2", "S-001", "P-B2", 2)
    local = sub.advise(st, "P-B1", now=NOW, cluster_id="C-002")
    assert local["exact_in_stock"] is True
    local_alt = sub.advise(st, "P-B1", now=NOW, cluster_id="C-001")
    assert local_alt["needs_substitute"] is True
    assert _names(local_alt) == ["P-B2"]


# 8. Belts: section must match, length within 1% is checked, a different section is blocked.
def test_belt_section_and_length_rules():
    st = _store()
    _part(st, "P-BE1", "belt", "V-belt A section 660 mm", "A-660", {"section": "A", "length_mm": 660})
    _part(st, "P-BE2", "belt", "V-belt A section 662 mm", "A-662", {"section": "A", "length_mm": 662})
    _part(st, "P-BE3", "belt", "V-belt B section 660 mm", "B-660", {"section": "B", "length_mm": 660})
    _part(st, "P-BE4", "belt", "V-belt A section 660 mm", "A-660-B", {"section": "A", "length_mm": 660})
    _stock(st, "I-1", "S-001", "P-BE2", 4)
    _stock(st, "I-2", "S-001", "P-BE3", 4)
    _stock(st, "I-3", "S-001", "P-BE4", 1)
    res = sub.advise(st, "P-BE1", now=NOW)
    assert _by_id(res, "P-BE2")["risk"] == sub.CHECK
    assert _by_id(res, "P-BE3")["risk"] == sub.BLOCKED
    assert _names(res)[0] == "P-BE4"


# 9. Free-text holes: an "other" part with no comparable fields must not be called safe.
def test_no_comparable_fields_is_never_safe():
    st = _store()
    _part(st, "P-O1", "other", "Pressure gauge", "PG-1", {})
    _part(st, "P-O2", "other", "Pressure gauge alt", "PG-2", {"range_bar": 10})
    _stock(st, "I-1", "S-001", "P-O2", 2)
    res = sub.advise(st, "P-O1", now=NOW)
    entry = _by_id(res, "P-O2")
    assert entry["risk"] == sub.BLOCKED
    assert any("no comparable" in b for b in entry["blockers"])


def test_summary_counts_match_listed_substitutes():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205", "6205", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-S", "bearing", "Bearing safe", "S", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-X", "bearing", "Bearing wrong bore", "X", {"bore_mm": 30, "od_mm": 52, "width_mm": 15})
    _stock(st, "I-1", "S-001", "P-S", 1)
    _stock(st, "I-2", "S-001", "P-X", 1)
    res = sub.advise(st, "P-B1", now=NOW)
    s = res["summary"]
    assert s["candidates"] == len(res["substitutes"]) == 2
    assert s[sub.SAFE] == 1 and s[sub.BLOCKED] == 1 and s[sub.CHECK] == 0


# 10. Real synthetic catalogue: every part can be advised without error and risk labels are valid.
def test_real_catalogue_smoke(catalogue):
    st = _store()
    for p in catalogue:
        st.put("parts", {k: v for k, v in p.items() if k != "en_name"})
    # Stock every second part at the first supplier so alternates exist.
    for i, p in enumerate(catalogue):
        if i % 2 == 0:
            _stock(st, f"I-{i:04d}", "S-001", p["id"], 1 + i % 7)
    checked = 0
    for p in catalogue[:60]:
        res = sub.advise(st, p["id"], now=NOW)
        for s in res["substitutes"]:
            assert s["risk"] in (sub.SAFE, sub.CHECK, sub.BLOCKED)
            assert 0.0 <= s["score"] <= 1.0
            assert s["category"] == p["category"]
        checked += 1
    assert checked == 60


# ---------------------------------------------------------------- HTTP router

@pytest.fixture
def client():
    st = _store()
    _part(st, "P-B1", "bearing", "Deep groove ball bearing 6205", "6205", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _part(st, "P-B2", "bearing", "Deep groove ball bearing 6205 alt", "6205-A", {"bore_mm": 25, "od_mm": 52, "width_mm": 15})
    _stock(st, "I-1", "S-001", "P-B2", 3)
    app = FastAPI()
    app.include_router(sub.router)
    app.dependency_overrides[sub.get_store] = lambda: st
    return TestClient(app)


def test_route_returns_advice(client):
    r = client.get("/api/v1/features/substitution/P-B1")
    assert r.status_code == 200
    body = r.json()
    assert body["needs_substitute"] is True
    assert body["substitutes"][0]["part_id"] == "P-B2"


def test_route_unknown_part_is_404(client):
    assert client.get("/api/v1/features/substitution/P-999").status_code == 404


def test_route_malformed_id_is_400(client):
    assert client.get("/api/v1/features/substitution/bad%20id!").status_code == 400
