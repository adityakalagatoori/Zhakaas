"""Part-name matching: normalisation, aliases, Hindi/Marathi, typos, spec mismatch cap."""

from __future__ import annotations

import pytest

from backend.src import matcher

CONFIDENT = 0.8


def top(text, catalogue):
    res = matcher.match_text(text, catalogue)
    return res[0] if res else None


def top_id(text, catalogue):
    t = top(text, catalogue)
    return t[0]["id"] if t else None


# --------------------------------------------------------------------- normalize

@pytest.mark.parametrize("raw, expected", [
    ("6205-2RSH", "6205 2rs"),
    ("6205zz", "6205 zz"),
    ("25 m.m. brg", "25mm bearing"),
    ("Ball Bearing 6205-2Z", "ball bearing 6205 zz"),
    ("", ""),
    ("  !!  ", ""),
    (None, ""),
])
def test_normalize_latin(raw, expected):
    assert matcher.normalize(raw) == expected


def test_normalize_hindi_and_marathi_family_names():
    assert matcher.normalize("बेयरिंग 6205") == "bearing 6205"
    assert matcher.normalize("बेअरिंग 6205-2RS") == "bearing 6205 2rs"
    assert "belt" in matcher.normalize("वी बेल्ट A-1016")
    assert "motor" in matcher.normalize("मोटार IM-1HP-4P")


def test_normalize_devanagari_digits_to_ascii():
    assert matcher.normalize("बेयरिंग ६२०५") == "bearing 6205"


def test_normalize_nfd_equals_nfc():
    import unicodedata

    nfc = "é बेयरिंग 6205"
    nfd = unicodedata.normalize("NFD", nfc)
    assert nfd != nfc
    assert matcher.normalize(nfd) == matcher.normalize(nfc)


def test_normalize_never_raises_on_odd_input():
    for value in ["🙂 नमस्ते ²³ ümlaut", "x" * 5000, 12345, "\x00\x01"]:
        assert isinstance(matcher.normalize(value), str)


def test_normalize_marathi_mm_unit():
    assert matcher.normalize("25 मिमी बेल्ट") == "25mm belt"


# --------------------------------------------------------------------- spec parsing

def test_parse_spec_designation_implies_bore():
    spec = matcher.parse_spec("bearing 6205")
    assert spec["bore_mm"] == 25 and spec["designation"] == "6205"


def test_parse_spec_explicit_dimensions():
    assert matcher.parse_spec("25x52x15 mm 230V 1440 rpm") == {
        "bore_mm": 25, "od_mm": 52, "width_mm": 15, "voltage_v": 230, "rpm": 1440,
    }


def test_parse_spec_empty_and_none():
    assert matcher.parse_spec("") == {}
    assert matcher.parse_spec(None) == {}


def test_parse_spec_voltage_not_confused_with_v_belt():
    assert matcher.parse_spec("10 v belt") == {}


# --------------------------------------------------------------------- aliases and families

def test_alias_exact_name_matches_part(catalogue):
    assert top_id("bearing 6205", catalogue) in {"P-012", "P-034"}


def test_exact_part_number_with_suffix(catalogue):
    t = top("6205-2RS", catalogue)
    assert t[0]["id"] == "P-034"
    assert t[1] >= CONFIDENT


def test_bare_designation_prefers_open_bearing(catalogue):
    assert top_id("6205", catalogue) == "P-012"


def test_explicit_shield_suffix_selects_sealed(catalogue):
    assert top_id("6205 2RS", catalogue) == "P-034"


def test_lowercase_hyphen_removed(catalogue):
    assert top_id("6205 2rs", catalogue) == "P-034"


# --------------------------------------------------------------------- Hindi / Marathi

def test_hindi_family_name_with_designation(catalogue):
    assert top_id("बेयरिंग 6205", catalogue) == "P-012"


def test_marathi_family_name_with_sealed_designation(catalogue):
    assert top_id("बेअरिंग 6205-2RS", catalogue) == "P-034"


def test_hindi_v_belt(catalogue):
    assert top_id("वी बेल्ट A-1016", catalogue) == "P-053"


def test_marathi_motor(catalogue):
    assert top_id("मोटार IM-1HP-4P", catalogue) == "P-134"


def test_decomposed_devanagari_matches(catalogue):
    import unicodedata

    assert top_id(unicodedata.normalize("NFD", "बेयरिंग 6205"), catalogue) == "P-012"


def test_devanagari_digits_match(catalogue):
    assert top_id("बेयरिंग ६२०५", catalogue) == "P-012"


# --------------------------------------------------------------------- typos and OCR-like text

def test_dropped_letter_in_family_name(catalogue):
    assert top_id("bearng 6205", catalogue) == "P-012"


def test_dropped_letter_in_valve_name_with_spec(catalogue):
    assert top_id("solenod valve 5/2 G1/4 24VDC", catalogue) == "P-116"


def test_transliterated_typo_pattaa(catalogue):
    assert top_id("pattaa B68", [
        {"id": "P-3", "canonical_name": "V-belt B-68", "part_number": "B-68",
         "aliases": ["v belt b68", "पट्टा बी 68"], "spec": {"width_mm": 17}},
    ]) == "P-3"


# --------------------------------------------------------------------- spec mismatch

def test_spec_mismatch_caps_score(catalogue):
    res = matcher.match_text("bearing 6205 bore 30", catalogue)
    assert res, "expected at least one candidate"
    part, score, notes = res[0]
    assert part["id"] == "P-012"
    assert score <= matcher.SPEC_MISMATCH_CAP
    assert any("bore_mm mismatch" in n for n in notes)


def test_spec_mismatch_cap_holds_for_every_candidate(catalogue):
    for text in ["bearing 6205 bore 30", "6205 od 40", "bearing 6206 bore 25"]:
        for _, score, notes in matcher.match_text(text, catalogue):
            if any("mismatch" in n for n in notes):
                assert score <= matcher.SPEC_MISMATCH_CAP


def test_spec_compatible_tolerances():
    assert matcher.spec_compatible({"bore_mm": 25}, {"bore_mm": 30})[0] is False
    assert matcher.spec_compatible({"bore_mm": 25}, {"bore_mm": 25.2}) == (True, [])
    assert matcher.spec_compatible({}, {"bore_mm": 30}) == (True, [])
    assert matcher.spec_compatible(None, None) == (True, [])
    ok, reasons = matcher.spec_compatible({"voltage_v": 24}, {"voltage_v": 230})
    assert not ok and reasons


# --------------------------------------------------------------------- no match, empty, bounds

@pytest.mark.parametrize("text", ["gear oil 90 EP", "hydraulic hose 1/2 inch"])
def test_unknown_consumables_do_not_match_confidently(text, catalogue):
    t = top(text, catalogue)
    assert t is None or t[1] < CONFIDENT


def test_sql_like_text_matches_nothing(catalogue):
    t = top("'; DROP TABLE parts; --", catalogue)
    assert t is None or t[1] < CONFIDENT


def test_empty_inputs_return_empty(catalogue):
    assert matcher.match_text("", catalogue) == []
    assert matcher.match_text("   ", catalogue) == []
    assert matcher.match_text(None, catalogue) == []
    assert matcher.match_text("bearing", []) == []
    assert matcher.match_text("bearing", None) == []


def test_results_capped_and_sorted(catalogue):
    res = matcher.match_text("bearing " * 300, catalogue)
    assert len(res) <= matcher.TOP_K
    scores = [s for _, s, _ in res]
    assert scores == sorted(scores, reverse=True)


def test_long_query_is_truncated_not_rejected(catalogue):
    res = matcher.match_text("6205 " + "x" * 2000, catalogue)
    assert isinstance(res, list)


def test_malformed_catalogue_rows_are_skipped():
    from types import SimpleNamespace

    bad = [object(), SimpleNamespace(id="X", canonical_name=None, aliases=5, spec="no")]
    assert matcher.match_text("bearing 6205", bad) == []


def test_emoji_and_unicode_do_not_break_matching(catalogue):
    assert top_id("🔩 bearing 6205", catalogue) == "P-012"
