"""Stock-sheet ingest: bad rows, quantity ranges, blanks, duplicates, Devanagari digits, size limit."""

from __future__ import annotations

import pytest

from backend.src import ingest

HEADER = "name,qty,unit\n"


def ingest_csv(body: str, supplier="S-001", source="sheet", strategy="max"):
    return ingest.ingest_stock_sheet(HEADER + body if not body.startswith("name") else body,
                                     supplier, source, duplicate_strategy=strategy)


def row_for(result, name_fragment):
    for row in result["rows"]:
        if name_fragment in row["raw_name"]:
            return row
    raise AssertionError(f"no row containing {name_fragment!r}: {result['rows']}")


# --------------------------------------------------------------------- basic contract

def test_header_and_rows_parsed():
    res = ingest_csv("6205 2RS,4,nos\nV-belt A-1016,2,pcs\n")
    assert len(res["rows"]) == 2
    assert res["report"]["accepted"] == 2
    assert res["report"]["rejected"] == 0
    assert row_for(res, "6205")["qty"] == 4


def test_semicolon_and_tab_delimiters_detected():
    semi = ingest.ingest_stock_sheet("name;qty\n6205 2RS;4\n", "S-001", "sheet")
    tab = ingest.ingest_stock_sheet("name\tqty\n6205 2RS\t4\n", "S-001", "sheet")
    assert semi["rows"][0]["qty"] == 4
    assert tab["rows"][0]["qty"] == 4


def test_bom_and_crlf_tolerated():
    res = ingest.ingest_stock_sheet("\ufeffname,qty\r\n6205 2RS,4\r\n", "S-001", "sheet")
    assert res["rows"][0]["qty"] == 4


def test_empty_text_yields_no_rows():
    res = ingest.ingest_stock_sheet("", "S-001", "sheet")
    assert res["rows"] == [] and res["report"]["total"] == 0


def test_rows_carry_supplier_and_source():
    res = ingest.ingest_stock_sheet(HEADER + "6205 2RS,4,nos\n", "S-007", "sms")
    row = res["rows"][0]
    assert row["supplier_id"] == "S-007" and row["source"] == "sms"
    assert row["expires_at"] > row["observed_at"]


# --------------------------------------------------------------------- bad rows

def test_row_without_name_is_rejected_not_stored():
    res = ingest_csv(",,4\n6205 2RS,4,nos\n")
    assert res["report"]["rejected"] == 1
    assert res["rejected"][0]["reason"] == "missing name"
    assert len(res["rows"]) == 1


def test_quantity_without_name_is_rejected():
    res = ingest_csv(",4,nos\n")
    assert res["rows"] == []
    assert res["rejected"]


def test_wrong_column_count_does_not_crash():
    res = ingest_csv("6205 2RS,4,nos,extra,more\nshort\n")
    assert isinstance(res["rows"], list)


def test_repeated_header_line_is_skipped():
    res = ingest_csv("name,qty,unit\n6205 2RS,4,nos\n")
    assert all(r["raw_name"].lower() != "name" for r in res["rows"])


def test_blank_row_ignored_or_rejected_not_stored():
    res = ingest_csv(",,\n6205 2RS,4,nos\n")
    assert len(res["rows"]) == 1


# --------------------------------------------------------------------- quantities and ranges

@pytest.mark.parametrize("raw, expected", [("4", 4), ("1,200", 1200), ("~5", 5), ("3.5", 3),
                                           ("nil", 0), ("zero", 0)])
def test_quantity_forms(raw, expected):
    res = ingest_csv(f'6205 2RS,"{raw}",nos\n')
    assert row_for(res, "6205")["qty"] == expected


def test_range_gives_null_qty_with_note():
    # EC-039 / CONTRACT.md: a range cannot become one quantity, so qty is null and a note says why.
    row = row_for(ingest_csv("6205 2RS,5-6,nos\n"), "6205")
    assert row["qty"] is None
    assert any("range" in n for n in row["notes"])


def test_range_confidence_lower_than_exact():
    exact = row_for(ingest_csv("6205 2RS,5,nos\n"), "6205")
    ranged = row_for(ingest_csv("6205 2RS,5-6,nos\n"), "6205")
    assert ranged["confidence"] < exact["confidence"]


@pytest.mark.parametrize("raw", ["-3", "four", "few", "many", "10+", "??"])
def test_uncertain_quantities_not_stored_as_negative_or_guessed_words(raw):
    res = ingest_csv(f"6205 2RS,{raw},nos\n")
    if not res["rows"]:
        assert res["rejected"], "a row with an unusable quantity must be rejected or kept with qty unknown"
        return
    row = row_for(res, "6205")
    assert row["qty"] is None or row["qty"] >= 0
    assert row["qty"] != -3


@pytest.mark.parametrize("raw", ["", "-", "?", "n/a", "tbd"])
def test_blank_quantity_is_unknown_not_zero(raw):
    row = row_for(ingest_csv(f"6205 2RS,{raw},nos\n"), "6205")
    assert row["qty"] is None


def test_zero_quantity_recorded_as_zero():
    assert row_for(ingest_csv("6205 2RS,0,nos\n"), "6205")["qty"] == 0


def test_vague_quantity_lowers_confidence():
    row = row_for(ingest_csv("6205 2RS,few,nos\n"), "6205")
    assert row["qty"] is None
    assert row["confidence"] < 0.5


def test_unit_mixup_recorded_not_silently_converted():
    row = row_for(ingest_csv("6205 2RS,2,pair\n"), "6205")
    assert row["qty"] == 2
    assert row["unit"] == "pair"


# --------------------------------------------------------------------- Devanagari digits

def test_devanagari_digit_quantity():
    row = row_for(ingest.ingest_stock_sheet("name,qty\n6205 2RS,\u096a\n", "S-001", "sheet"), "6205")
    assert row["qty"] == 4


def test_devanagari_digits_in_multi_digit_quantity():
    row = row_for(ingest.ingest_stock_sheet("name,qty\n6205 2RS,\u0966\u0968\n", "S-001", "sheet"), "6205")
    assert row["qty"] == 2  # \u0966\u0968 is "02"


# --------------------------------------------------------------------- duplicates

def test_identical_duplicate_rows_merged_and_counted_once():
    res = ingest_csv("6205 2RS,4,nos\n6205 2RS,4,nos\n")
    assert len(res["rows"]) == 1
    assert res["rows"][0]["qty"] == 4
    assert res["report"]["duplicates_merged"] == 1


def test_duplicate_strategy_max_is_default():
    res = ingest_csv("6205 2RS,4,nos\n6205 2RS,9,nos\n")
    assert res["rows"][0]["qty"] == 9


def test_duplicate_strategy_sum_adds_separate_bins():
    res = ingest_csv("6205 2RS,4,nos\n6205 2RS,9,nos\n", strategy="sum")
    assert res["rows"][0]["qty"] == 13


def test_conflicting_quantities_are_flagged():
    res = ingest_csv("6205 2RS,4,nos\n6205 2RS,9,nos\n")
    assert res["report"]["unit_conflicts"] >= 1 or any("max" in n or "conflict" in n
                                                        for n in res["rows"][0]["notes"])


# --------------------------------------------------------------------- size and argument limits

def test_input_over_500_kb_rejected():
    big = HEADER + ("6205 2RS,4,nos\n" * ((500 * 1024) // 15 + 10))
    assert len(big.encode("utf-8")) > 500 * 1024
    with pytest.raises(ValueError, match="500 KB"):
        ingest.ingest_stock_sheet(big, "S-001", "sheet")


def test_input_just_under_500_kb_accepted():
    line = "6205 2RS,4,nos\n"
    body = HEADER + line * ((500 * 1024 - len(HEADER)) // len(line) - 1)
    assert len(body.encode("utf-8")) <= 500 * 1024
    res = ingest.ingest_stock_sheet(body, "S-001", "sheet")
    assert res["report"]["total"] > 0


@pytest.mark.parametrize("kwargs", [
    {"text": 123, "supplier_id": "S-001", "source": "sheet"},
    {"text": "name,qty\n6205,4\n", "supplier_id": "  ", "source": "sheet"},
    {"text": "name,qty\n6205,4\n", "supplier_id": "S-001", "source": "fax"},
    {"text": "name,qty\n6205,4\n", "supplier_id": "S-001", "source": "sheet", "duplicate_strategy": "avg"},
])
def test_invalid_arguments_rejected(kwargs):
    text = kwargs.pop("text")
    supplier = kwargs.pop("supplier_id")
    source = kwargs.pop("source")
    with pytest.raises(ValueError):
        ingest.ingest_stock_sheet(text, supplier, source, **kwargs)


def test_nul_bytes_and_control_characters_do_not_crash():
    res = ingest.ingest_stock_sheet("name,qty\n6205\x00 2RS,4\n", "S-001", "sheet")
    assert isinstance(res["rows"], list)


# --------------------------------------------------------------------- SMS parsing

def test_sms_shorthand_parsed():
    res = ingest.parse_sms("6205 2rs 4 pc avl", "S-001")
    assert res is not None
    rows = res.get("rows", [])
    assert rows and rows[0]["qty"] == 4


def test_sms_empty_text_not_an_error_with_no_rows():
    res = ingest.parse_sms("", "S-001")
    assert res.get("rows", []) == []
