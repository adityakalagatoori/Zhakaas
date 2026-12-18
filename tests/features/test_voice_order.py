"""Voice and text order parser: phrases in English, Hindi and Marathi, edge cases, endpoint limits."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.src.features import voice_order as vo

PARSE = "/api/v1/features/voice/parse"


@pytest.fixture(scope="module")
def client() -> TestClient:
    app = FastAPI()
    app.include_router(vo.router)
    return TestClient(app)


# (phrase, language, quantity, urgency, part_text substring, quantity_source)
PHRASES = [
    # Hindi (romanised)
    ("chhe nos six-o-five-two-RS bearing chahiye, line band hai", "hi", 6, "critical", "6052", "explicit"),
    ("do sensor chahiye urgent", "hi", 2, "high", "sensor", "explicit"),
    ("teen motor chahiye, machine ruk gayi", "hi", 3, "critical", "motor", "explicit"),
    ("ek belt chahiye", "hi", 1, "normal", "belt", "explicit"),
    ("paanch nos bearing 6205 2RS chahiye", "hi", 5, "normal", "6205", "explicit"),
    # Marathi (romanised)
    ("ek belt pahije, line band aahe", "mr", 1, "critical", "belt", "explicit"),
    ("sahaa nag valve pahije, machine band aahe", "mr", 6, "critical", "valve", "explicit"),
    ("don seal pahijet lavkar", "mr", 2, "high", "seal", "explicit"),
    ("dahaa bearing pahije", "mr", 10, "normal", "bearing", "explicit"),
    # Devanagari (Hindi and Marathi)
    ("५ नग बेअरिंग 6205 २RS चाहिए लाइन बंद है", "hi", 5, "critical", "bearing", "explicit"),
    ("छह बेयरिंग चाहिए", "hi", 6, "normal", "bearing", "explicit"),
    ("तीन मोटर पाहिजेत, मशीन रुक गई", "mr", 3, "critical", "motor", "explicit"),
    ("नऊ बेल्ट पाहिजे, मशीन बंद आहे", "mr", 9, "critical", "belt", "explicit"),
    # English
    ("two valve line down", "en", 2, "critical", "valve", "explicit"),
    ("pump 3 nos machine breakdown", "en", 3, "critical", "pump", "explicit"),
    ("qty: 12 seal urgent", "en", 12, "high", "seal", "explicit"),
    ("bearing 6205 2rs", "en", 1, "normal", "6205", "default"),
]


@pytest.mark.parametrize("phrase, lang, qty, urgency, part, qty_src", PHRASES)
def test_phrase_parses(phrase, lang, qty, urgency, part, qty_src):
    res = vo.parse_voice_order(phrase)
    assert res["language"] == lang, res
    assert res["quantity"] == qty, res
    assert res["quantity_source"] == qty_src, res
    assert res["urgency"] == urgency, res
    assert part in res["part_text"], res
    assert res["created"] is False
    assert res["draft"]["status"] == "draft"


def test_six_o_five_two_spelled_code_becomes_digits():
    res = vo.parse_voice_order("chhe nos six-o-five-two-RS bearing chahiye")
    assert res["quantity"] == 6
    assert "6052" in res["part_text"]
    assert "six" not in res["part_text"]


def test_line_band_phrase_is_removed_from_part_text():
    res = vo.parse_voice_order("ek belt pahije, line band aahe")
    assert "band" not in res["part_text"].split()
    assert res["line_down"] is True
    assert res["matched_phrases"] and "line band" in res["matched_phrases"][0]


def test_devanagari_part_word_is_normalised_through_matcher():
    res = vo.parse_voice_order("छह बेयरिंग चाहिए")
    assert res["part_text"] == "bearing"


def test_devanagari_digits_are_converted():
    res = vo.parse_voice_order("५ नग बेअरिंग")
    assert res["quantity"] == 5


def test_quantity_out_of_range_is_flagged_not_guessed():
    res = vo.parse_voice_order("zero nos bearing")
    assert res["quantity_source"] == "default"
    assert "quantity_out_of_range" in res["warnings"]
    assert res["needs_confirmation"] is True


def test_missing_part_is_flagged():
    res = vo.parse_voice_order("line band hai")
    assert res["part_text"] == ""
    assert "part_not_found" in res["warnings"]
    assert res["needs_confirmation"] is True


def test_non_order_text_is_not_a_line_down_by_accident():
    res = vo.parse_voice_order("bearing 6205 2rs")
    assert res["line_down"] is False
    assert res["urgency"] == "normal"


def test_parser_never_raises_on_odd_input():
    for odd in ["   ", "!!!", "???", "\u200b\u200b", "छ" * 50, "one-two", "0 nos"]:
        res = vo.parse_voice_order(odd)
        assert res["created"] is False
        assert 0.0 <= res["confidence"] <= 1.0


def test_endpoint_parses_valid_phrase(client):
    resp = client.post(PARSE, json={"text": "chhe nos six-o-five-two-RS bearing chahiye, line band hai"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["quantity"] == 6
    assert body["urgency"] == "critical"
    assert body["created"] is False


def test_endpoint_rejects_empty_string(client):
    resp = client.post(PARSE, json={"text": ""})
    assert resp.status_code == 422


def test_endpoint_rejects_whitespace_only(client):
    resp = client.post(PARSE, json={"text": "    \n\t  "})
    assert resp.status_code == 422


def test_endpoint_rejects_600_characters(client):
    resp = client.post(PARSE, json={"text": "a" * 600})
    assert resp.status_code == 422


def test_endpoint_accepts_exactly_500_characters(client):
    text = "bearing " + "a" * 492
    assert len(text) == 500
    resp = client.post(PARSE, json={"text": text})
    assert resp.status_code == 200


def test_endpoint_rejects_missing_text_field(client):
    resp = client.post(PARSE, json={"msg": "bearing"})
    assert resp.status_code == 422


def test_router_prefix_is_fixed():
    assert vo.router.prefix == "/api/v1/features/voice"
