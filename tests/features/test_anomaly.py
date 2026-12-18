"""Counterfeit and anomaly check: each of the five rules, the clean-listing path, and the HTTP route."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src.features import anomaly as an

ROOT = Path(__file__).resolve().parents[2]
WORLD = ROOT / "data" / "synthetic" / "world.json"

T0 = "2026-12-18T09:00:00Z"


def L(**kw) -> an.ListingIn:
    base = dict(
        supplier_id="S-001",
        part_id="P-001",
        category="bearing",
        raw_name="Deep groove ball bearing 6000",
        part_number="6000",
        qty=10,
        price_inr=500.0,
        observed_at=T0,
    )
    base.update(kw)
    return an.ListingIn(**base)


def peers_at_price(prices, **kw):
    """Comparable listings from other suppliers, posted at different times (a normal market)."""
    out = []
    for i, price in enumerate(prices):
        out.append(L(
            supplier_id=f"S-{100 + i:03d}",
            price_inr=price,
            id=f"peer-{i}",
            observed_at=f"2026-12-18T0{1 + i}:00:00Z",
            raw_name=f"Bearing 6000 from supplier {i}",
            **kw,
        ))
    return out


def rules_hit(result):
    return {r["rule"] for r in result["reasons"]}


# ---------------------------------------------------------------- clean listing

def test_ordinary_listing_passes():
    peers = peers_at_price([480.0, 510.0, 495.0, 520.0])
    res = an.check_listing(L(), peers, counterfeit_flagged=False)
    assert res["risk_score"] == 0
    assert res["recommended_action"] == "show"
    assert res["reasons"] == []
    assert res["review_only"] is True


def test_ordinary_listing_without_context_passes():
    res = an.check_listing(L(), [], counterfeit_flagged=False)
    assert res["recommended_action"] == "show"
    assert res["risk_score"] == 0


# ---------------------------------------------------------------- rule 1: price

def test_price_far_below_median_is_flagged():
    peers = peers_at_price([500.0, 510.0, 490.0, 505.0])
    res = an.check_listing(L(price_inr=150.0), peers)  # 30% of ~502
    assert "price_below_cluster_median" in rules_hit(res)
    assert res["recommended_action"] != "show"


def test_price_at_boundary_is_not_flagged():
    peers = peers_at_price([500.0, 500.0, 500.0])
    res = an.check_listing(L(price_inr=200.0), peers)  # exactly 40 percent
    assert "price_below_cluster_median" not in rules_hit(res)


def test_price_rule_needs_three_comparables():
    peers = peers_at_price([500.0, 500.0])
    res = an.check_listing(L(price_inr=10.0), peers)
    assert "price_below_cluster_median" not in rules_hit(res)
    assert res["rules"]["price_below_cluster_median"] == "skipped: fewer than 3 priced comparables"


def test_price_rule_ignores_other_parts():
    other = [L(supplier_id=f"S-{200+i}", part_id="P-999", part_number="7000", price_inr=900.0)
             for i in range(4)]
    res = an.check_listing(L(price_inr=10.0), other)
    assert "price_below_cluster_median" not in rules_hit(res)


# ---------------------------------------------------------------- rule 2: part number format

@pytest.mark.parametrize("category,pn", [
    ("bearing", "6000"), ("bearing", "30205"), ("bearing", "6205-2RS"),
    ("belt", "A-1016"), ("belt", "B-2540"),
    ("valve", "SV-3/2-G1/2-24VDC"), ("valve", "SV-2/2-NC-G1/4-220VAC"),
    ("motor", "IM-5HP-4P"), ("motor", "IM-0.5HP-2P"),
    ("gearbox", "GB-HX-100-1:10"), ("gearbox", "GB-PL-1:5"),
    ("seal", "OR-25X2.5"), ("seal", "MS-40"), ("seal", "LSK-40"),
    ("sensor", "PROX-M12-NPN-NO-4MM"),
])
def test_known_part_number_formats_pass(category, pn):
    res = an.check_listing(L(category=category, part_number=pn), [])
    assert "part_number_format" not in rules_hit(res)


@pytest.mark.parametrize("category,pn", [
    ("bearing", "XYZ##"), ("belt", "A1016"), ("valve", "SV32G12"),
    ("motor", "5HP"), ("seal", "OR25"), ("gearbox", "GB100"),
])
def test_unknown_part_number_format_is_flagged(category, pn):
    res = an.check_listing(L(category=category, part_number=pn), [])
    assert "part_number_format" in rules_hit(res)


def test_part_number_without_category_matches_any_category():
    assert an.part_number_matches("6000", None)
    assert not an.part_number_matches("!!??", None)


def test_missing_part_number_is_not_flagged_by_format_rule():
    res = an.check_listing(L(part_number=None), [])
    assert "part_number_format" not in rules_hit(res)


def test_every_synthetic_canonical_part_number_matches_its_category():
    if not WORLD.exists():
        pytest.skip("synthetic world not generated")
    world = json.loads(WORLD.read_text(encoding="utf-8"))
    bad = [p["part_number"] for p in world["parts"]
           if not an.part_number_matches(p["part_number"], p["category"])]
    assert bad == []


# ---------------------------------------------------------------- rule 3: duplicate listing

def test_identical_listing_from_other_supplier_same_time_is_flagged():
    twin = L(supplier_id="S-777", id="twin")
    res = an.check_listing(L(), [twin])
    assert "duplicate_listing" in rules_hit(res)
    assert res["recommended_action"] == "hide_pending_review"


def test_same_text_different_time_is_not_a_duplicate():
    twin = L(supplier_id="S-777", observed_at="2026-12-18T10:00:00Z")
    res = an.check_listing(L(), [twin])
    assert "duplicate_listing" not in rules_hit(res)


def test_same_supplier_same_time_is_not_a_duplicate():
    twin = L(supplier_id="S-001", id="own")
    res = an.check_listing(L(), [twin])
    assert "duplicate_listing" not in rules_hit(res)


def test_duplicate_matches_on_timestamp_equivalence_across_formats():
    # 09:00Z and 14:30+05:30 are the same instant.
    twin = L(supplier_id="S-777", observed_at="2026-12-18T14:30:00+05:30")
    res = an.check_listing(L(), [twin])
    assert "duplicate_listing" in rules_hit(res)


# ---------------------------------------------------------------- rule 4: quantity jump

def test_quantity_jump_over_ten_times_in_a_day_is_flagged():
    prev = L(qty=5, observed_at="2026-12-17T10:00:00Z", id="prev")
    res = an.check_listing(L(qty=80), [prev])  # 16x
    assert "quantity_jump" in rules_hit(res)


def test_quantity_jump_exactly_ten_times_is_not_flagged():
    prev = L(qty=5, observed_at="2026-12-17T10:00:00Z", id="prev")
    res = an.check_listing(L(qty=50), [prev])
    assert "quantity_jump" not in rules_hit(res)


def test_quantity_jump_outside_24_hours_is_ignored():
    prev = L(qty=1, observed_at="2026-12-16T08:00:00Z", id="prev")
    res = an.check_listing(L(qty=500), [prev])
    assert "quantity_jump" not in rules_hit(res)


def test_quantity_jump_from_zero_baseline_uses_one():
    prev = L(qty=0, observed_at="2026-12-18T05:00:00Z", id="prev")
    assert "quantity_jump" in rules_hit(an.check_listing(L(qty=11), [prev]))
    assert "quantity_jump" not in rules_hit(an.check_listing(L(qty=10), [prev]))


def test_quantity_jump_uses_other_supplier_listings_never():
    prev = L(supplier_id="S-555", qty=1, observed_at="2026-12-18T05:00:00Z")
    res = an.check_listing(L(qty=500), [prev])
    assert "quantity_jump" not in rules_hit(res)


def test_missing_quantity_skips_jump_rule():
    prev = L(qty=1, observed_at="2026-12-18T05:00:00Z")
    res = an.check_listing(L(qty=None), [prev])
    assert res["rules"]["quantity_jump"] == "skipped: no quantity"


# ---------------------------------------------------------------- rule 5: supplier review flag

def test_counterfeit_flagged_supplier_is_flagged_and_held():
    res = an.check_listing(L(), [], counterfeit_flagged=True)
    assert "supplier_review_flag" in rules_hit(res)
    assert res["recommended_action"] == "hide_pending_review"


def test_flag_message_does_not_name_the_supplier():
    res = an.check_listing(L(), [], counterfeit_flagged=True)
    text = " ".join(r["message"] for r in res["reasons"])
    assert "S-001" not in text and "Jyoti" not in text
    assert "accus" not in text.lower()


# ---------------------------------------------------------------- scoring and actions

def test_warning_band_for_single_moderate_signal():
    res = an.check_listing(L(part_number="XYZ##", category="bearing"), [])
    assert res["risk_score"] == an.WEIGHTS["part_number_format"]
    assert res["recommended_action"] == "show_with_warning"
    assert res["risk_level"] == "medium"


def test_scores_add_and_cap_at_100():
    peers = peers_at_price([500.0, 500.0, 500.0])
    prev = L(qty=1, observed_at="2026-12-18T05:00:00Z", id="prev")
    listing = L(price_inr=10.0, qty=100, part_number="??", observed_at=T0)
    twin = L(supplier_id="S-777", price_inr=10.0, qty=100, part_number="??", id="twin")
    res = an.check_listing(listing, peers + [prev, twin], counterfeit_flagged=True)
    assert res["risk_score"] == 100
    assert res["recommended_action"] == "hide_pending_review"
    assert res["risk_level"] == "high"


def test_listing_id_excluded_from_its_own_peers():
    self_copy = L(supplier_id="S-777", id="same")
    listing = L(id="same")
    res = an.check_listing(listing, [self_copy])
    assert "duplicate_listing" not in rules_hit(res)


def test_listing_model_rejects_unknown_fields_and_bad_category():
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        an.ListingIn(supplier_id="S-1", observed_at=T0, bogus=1)
    with pytest.raises(ValidationError):
        an.ListingIn(supplier_id="S-1", observed_at=T0, category="gizmo")
    with pytest.raises(ValidationError):
        an.ListingIn(supplier_id="S-1", observed_at="not a time")


# ---------------------------------------------------------------- HTTP route

@pytest.fixture()
def client():
    app = FastAPI()
    app.include_router(an.router)
    return TestClient(app)


ROUTE = "/api/v1/features/anomaly/check"


def test_route_clean_listing_returns_show(client):
    body = {"listing": L().model_dump(), "peers": [], "counterfeit_flagged": False}
    resp = client.post(ROUTE, json=body)
    assert resp.status_code == 200
    data = resp.json()
    assert data["recommended_action"] == "show"
    assert data["risk_score"] == 0


def test_route_flags_duplicate_and_returns_hide(client):
    body = {
        "listing": L().model_dump(),
        "peers": [L(supplier_id="S-777").model_dump()],
        "counterfeit_flagged": False,
    }
    data = client.post(ROUTE, json=body).json()
    assert data["recommended_action"] == "hide_pending_review"
    assert "duplicate_listing" in {r["rule"] for r in data["reasons"]}


def test_route_looks_up_flag_from_world_when_omitted(client):
    if not WORLD.exists():
        pytest.skip("synthetic world not generated")
    world = json.loads(WORLD.read_text(encoding="utf-8"))
    flagged = next(s["id"] for s in world["suppliers"] if s["counterfeit_flagged"])
    clean = next(s["id"] for s in world["suppliers"] if not s["counterfeit_flagged"])
    data = client.post(ROUTE, json={"listing": L(supplier_id=flagged).model_dump()}).json()
    assert "supplier_review_flag" in {r["rule"] for r in data["reasons"]}
    data = client.post(ROUTE, json={"listing": L(supplier_id=clean).model_dump()}).json()
    assert data["recommended_action"] == "show"


def test_route_rejects_bad_body(client):
    resp = client.post(ROUTE, json={"listing": {"supplier_id": "S-1"}})
    assert resp.status_code == 422


def test_route_rejects_unknown_top_level_field(client):
    resp = client.post(ROUTE, json={"listing": L().model_dump(), "extra": 1})
    assert resp.status_code == 422


def test_router_prefix():
    assert an.router.prefix == "/api/v1/features/anomaly"
