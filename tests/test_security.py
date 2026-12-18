"""Security helpers: phone masking, PII redaction and rejection, consent, rate limiter, text sanitising."""

from __future__ import annotations

import pytest

from backend.src import security


# --------------------------------------------------------------------- phone masking

@pytest.mark.parametrize("raw, expected", [
    ("+91 98765 43210", "**********10"),
    ("9876543210", "********10"),
    ("+91-9855510001", "**********01"),
])
def test_mask_phone_keeps_last_two_digits(raw, expected):
    assert security.mask_phone(raw) == expected


@pytest.mark.parametrize("raw", [None, "", "abc"])
def test_mask_phone_without_digits(raw):
    assert security.mask_phone(raw) == "**"


def test_mask_phone_never_leaks_middle_digits():
    masked = security.mask_phone("9876543210")
    assert "98765" not in masked and "3210" not in masked


# --------------------------------------------------------------------- redaction

def test_redact_phone_email_pan_aadhaar_and_upi():
    text = "Call 98765 43210 or +91-9123456789, mail ravi@factory.co.in"
    out = security.redact(text)
    assert "98765" not in out and "9123456789" not in out and "ravi@" not in out
    assert "[EMAIL]" in out
    assert security.redact("pay to 9876543210@ybl now") == "pay to [UPI] now"
    assert security.redact("Aadhaar 1234 5678 9012 here") == "Aadhaar [AADHAAR] here"
    assert security.redact("Aadhaar 123456789012") == "Aadhaar [AADHAAR]"
    assert security.redact("PAN ABCDE1234F ok") == "PAN [PAN] ok"


def test_redact_leaves_part_numbers_alone():
    assert security.redact("part 12345 qty 5") == "part 12345 qty 5"
    assert security.redact("6205-2RS") == "6205-2RS"


def test_redact_handles_none_and_non_strings():
    assert security.redact(None) == ""
    assert security.redact(12) == "12"


# --------------------------------------------------------------------- personal field rejection

def test_clean_payload_has_no_personal_fields():
    assert security.reject_personal_fields({"name": "x"}) == []


def test_personal_keys_found_case_insensitively():
    assert security.reject_personal_fields({"PAN": "a", "email": "b", "name": "c"}) == ["email", "pan"]


def test_personal_keys_found_in_nested_structures():
    found = security.reject_personal_fields({"meta": {"ifsc": "X"}, "items": [{"address": "y"}]})
    assert found == ["address", "ifsc"]


def test_similar_but_not_forbidden_keys_allowed():
    assert security.reject_personal_fields({"aadhaar_hint": 1}) == []


# --------------------------------------------------------------------- consent

def test_consent_requires_true_flag_and_version():
    assert security.check_consent({"consent_given": True, "consent_version": "v1"}) is True


@pytest.mark.parametrize("profile", [
    {"consent_given": True},
    {"consent_given": "yes", "consent_version": "v1"},
    {"consent_given": True, "consent_version": "  "},
    {"consent_given": False, "consent_version": "v1"},
    None,
    "consent",
])
def test_consent_rejected_when_incomplete(profile):
    assert security.check_consent(profile) is False


# --------------------------------------------------------------------- rate limiter

def test_rate_limiter_sliding_window():
    rl = security.RateLimiter(max_per_minute=3)
    assert [rl.allow("a", 0.0) for _ in range(4)] == [True, True, True, False]
    assert rl.allow("b", 0.0) is True
    assert rl.allow("a", 59.0) is False
    assert rl.allow("a", 60.5) is True


def test_rate_limiter_100_per_minute_boundary():
    rl = security.RateLimiter(max_per_minute=100)
    results = [rl.allow("203.0.113.7", 0.0) for _ in range(101)]
    assert results[:100] == [True] * 100
    assert results[100] is False


def test_rate_limiter_bounded_client_table_evicts_oldest():
    rl = security.RateLimiter(max_per_minute=1, max_clients=2)
    rl.allow("x", 0.0)
    rl.allow("y", 0.0)
    rl.allow("z", 0.0)
    assert len(rl._hits) == 2
    assert rl.allow("x", 0.0) is True


def test_rate_limiter_invalid_config_clamped():
    rl = security.RateLimiter(max_per_minute=0, max_clients=0)
    assert rl.max_per_minute >= 1 and rl.max_clients >= 1


def test_rate_limiter_clients_are_independent():
    rl = security.RateLimiter(max_per_minute=1)
    assert rl.allow("ip-1", 0.0) is True
    assert rl.allow("ip-2", 0.0) is True
    assert rl.allow("ip-1", 0.1) is False


# --------------------------------------------------------------------- sanitize_text

def test_sanitize_removes_controls_and_collapses_whitespace():
    assert security.sanitize_text("a\x00b\tc\n\nd   e") == "ab c d e"


def test_sanitize_truncates_and_strips_trailing_space():
    assert security.sanitize_text("abc def ghi", max_len=7) == "abc def"


def test_sanitize_none_and_non_string():
    assert security.sanitize_text(None) == ""
    assert security.sanitize_text(42) == "42"


def test_sanitize_zero_or_negative_max_len_gives_empty():
    assert security.sanitize_text("hello", max_len=0) == ""
    assert security.sanitize_text("hello", max_len=-1) == ""


def test_sanitize_keeps_devanagari_and_emoji():
    assert security.sanitize_text("बेयरिंग 6205 🔩") == "बेयरिंग 6205 🔩"
