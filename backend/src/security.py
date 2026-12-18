"""SpareSetu security helpers (P10).

Standard library only. Covers input sanitising, personal-data rejection,
redaction for logs and responses, consent checks and a bounded sliding-window
rate limiter.
"""

from __future__ import annotations

import re
import threading
import unicodedata
from collections import OrderedDict, deque
from typing import Any

MAX_BODY_BYTES = 65536

_PERSONAL_FIELDS = frozenset(
    {
        "aadhaar",
        "pan",
        "bank_account",
        "account_number",
        "ifsc",
        "full_phone",
        "email",
        "address",
    }
)

# Order matters: UPI ids are matched before e-mail-less patterns, and
# Aadhaar before phone so a 12-digit run is not partially read as a phone.
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}")
_UPI_RE = re.compile(r"(?<![A-Za-z0-9._\-])[A-Za-z0-9._\-]{2,256}@[A-Za-z]{2,64}(?![A-Za-z0-9.\-])")
_AADHAAR_RE = re.compile(r"(?<!\d)\d{4}[ \-]?\d{4}[ \-]?\d{4}(?!\d)")
_PHONE_RE = re.compile(r"(?<!\d)(?:\+?91[\s\-]?|0)?([6-9]\d{4}[\s\-]?\d{5})(?!\d)")
_PAN_RE = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b", re.IGNORECASE)

_WS_RE = re.compile(r"\s+")


def mask_phone(phone: Any) -> str:
    """Keep only the last two digits, e.g. '+91 98765 43210' -> '********10'.

    Returns '**' when the value is missing or contains no digits.
    """
    if phone is None:
        return "**"
    digits = re.sub(r"\D", "", str(phone))
    if not digits:
        return "**"
    if len(digits) <= 2:
        return "**" + digits
    return "*" * max(len(digits) - 2, 2) + digits[-2:]


def redact(text: Any) -> str:
    """Mask personal identifiers in free text (safe for logs and responses)."""
    if text is None:
        return ""
    out = str(text)
    out = _EMAIL_RE.sub("[EMAIL]", out)
    out = _UPI_RE.sub("[UPI]", out)
    out = _AADHAAR_RE.sub("[AADHAAR]", out)
    out = _PHONE_RE.sub(lambda m: mask_phone(m.group(1)), out)
    out = _PAN_RE.sub("[PAN]", out)
    return out


# Keys whose value is a phone number. Their value is always stored and returned masked.
PHONE_KEYS = frozenset({"contact_phone", "phone", "mobile", "phone_number", "full_phone"})


def is_masked(value: Any) -> bool:
    """True for a value already in stored form: no plain digits, or asterisks present."""
    text = str(value)
    return "*" in text or not re.search(r"\d", text)


def contains_personal(value: Any) -> bool:
    """True when free text holds an email, UPI id, Aadhaar, PAN or phone-like run."""
    if value is None:
        return False
    text = str(value)
    return redact(text) != text


def _is_structural_key(name: str) -> bool:
    """Keys holding ids or timestamps. Their text is never rewritten, so a stored key stays valid."""
    return name == "id" or name.endswith("_id") or name.endswith("_at") or name.endswith("_ids")


def scrub(value: Any) -> Any:
    """Return a copy of `value` safe to persist or return.

    Phone-keyed fields (PHONE_KEYS) are masked with mask_phone; every string is passed
    through redact(), so a phone, e-mail, UPI, Aadhaar or PAN found in free text is masked.
    Dicts, lists and tuples are walked recursively. Id and timestamp keys (see
    _is_structural_key) are copied unchanged so stored keys stay valid. Other scalars are
    returned unchanged.
    """
    if isinstance(value, dict):
        out: dict = {}
        for key, item in value.items():
            name = key.strip().lower() if isinstance(key, str) else ""
            if name in PHONE_KEYS and isinstance(item, str) and item:
                out[key] = item if is_masked(item) else mask_phone(item)
            elif _is_structural_key(name):
                out[key] = item  # identifiers and timestamps are not free text
            else:
                out[key] = scrub(item)
        return out
    if isinstance(value, (list, tuple)):
        return [scrub(item) for item in value]
    if isinstance(value, str):
        return redact(value)
    return value


def reject_personal_fields(data: Any) -> list[str]:
    """Return sorted, unique names of forbidden personal keys found anywhere in `data`.

    Matching is case-insensitive and recurses into nested dicts and lists.
    An empty list means the payload is clean.
    """
    found: set[str] = set()

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if isinstance(key, str) and key.strip().lower() in _PERSONAL_FIELDS:
                    found.add(key.strip().lower())
                _walk(value)
        elif isinstance(node, (list, tuple)):
            for item in node:
                _walk(item)

    _walk(data)
    return sorted(found)


def check_consent(profile: Any) -> bool:
    """True only when consent_given is exactly True and consent_version is set."""
    if not isinstance(profile, dict):
        return False
    if profile.get("consent_given") is not True:
        return False
    version = profile.get("consent_version")
    if version is None:
        return False
    if isinstance(version, str) and not version.strip():
        return False
    return True


class RateLimiter:
    """Sliding-window limiter with a bounded number of tracked clients.

    Each client may make `max_per_minute` calls in any 60-second window.
    At most `max_clients` identities are tracked; the least recently seen
    client is evicted when the table is full, and idle clients are swept
    periodically, so memory stays bounded under any client-id churn.
    """

    WINDOW_SECONDS = 60.0

    def __init__(self, max_per_minute: int = 60, max_clients: int = 10000) -> None:
        self.max_per_minute = max(1, int(max_per_minute))
        self.max_clients = max(1, int(max_clients))
        self._hits: "OrderedDict[str, deque[float]]" = OrderedDict()
        self._lock = threading.Lock()
        self._calls_since_sweep = 0
        self._sweep_every = 256

    def _prune(self, window: deque, now: float) -> None:
        cutoff = now - self.WINDOW_SECONDS
        while window and window[0] <= cutoff:
            window.popleft()

    def _sweep(self, now: float) -> None:
        stale = []
        for cid, window in self._hits.items():
            self._prune(window, now)
            if not window:
                stale.append(cid)
        for cid in stale:
            del self._hits[cid]

    def allow(self, client_id: str, now: float) -> bool:
        key = str(client_id)
        now = float(now)
        with self._lock:
            self._calls_since_sweep += 1
            if self._calls_since_sweep >= self._sweep_every:
                self._calls_since_sweep = 0
                self._sweep(now)

            window = self._hits.get(key)
            if window is None:
                if len(self._hits) >= self.max_clients:
                    self._hits.popitem(last=False)
                window = deque()
                self._hits[key] = window
            else:
                self._hits.move_to_end(key)

            self._prune(window, now)
            if len(window) >= self.max_per_minute:
                return False
            window.append(now)
            return True


_CONTROL_SPACE = frozenset("\t\n\r\v\f")


def sanitize_text(text: Any, max_len: int = 500) -> str:
    """Remove control characters and NULs, collapse whitespace, truncate to max_len."""
    if text is None:
        return ""
    chars = []
    for ch in str(text):
        if ch in _CONTROL_SPACE:
            chars.append(" ")
        elif ch == "\x00" or unicodedata.category(ch) == "Cc":
            continue
        else:
            chars.append(ch)
    cleaned = _WS_RE.sub(" ", "".join(chars)).strip()
    if max_len is None or max_len <= 0:
        return ""
    return cleaned[:max_len].rstrip()


if __name__ == "__main__":
    # mask_phone
    assert mask_phone("+91 98765 43210") == "**********10"
    assert mask_phone("9876543210") == "********10"
    assert mask_phone(None) == "**"
    assert mask_phone("") == "**"
    assert mask_phone("abc") == "**"

    # redact
    r = redact("Call 98765 43210 or +91-9123456789, mail ravi@factory.co.in")
    assert "98765" not in r and "9123456789" not in r and "ravi@" not in r, r
    assert "[EMAIL]" in r
    assert redact("pay to 9876543210@ybl now") == "pay to [UPI] now", redact("pay to 9876543210@ybl now")
    assert redact("Aadhaar 1234 5678 9012 here") == "Aadhaar [AADHAAR] here"
    assert redact("Aadhaar 123456789012") == "Aadhaar [AADHAAR]"
    assert redact("PAN ABCDE1234F ok") == "PAN [PAN] ok"
    assert redact("part 12345 qty 5") == "part 12345 qty 5"
    assert redact(None) == ""

    # reject_personal_fields
    assert reject_personal_fields({"name": "x"}) == []
    assert reject_personal_fields({"PAN": "a", "email": "b", "name": "c"}) == ["email", "pan"]
    assert reject_personal_fields({"meta": {"ifsc": "X"}, "items": [{"address": "y"}]}) == ["address", "ifsc"]
    assert reject_personal_fields({"aadhaar_hint": 1}) == []

    # check_consent
    assert check_consent({"consent_given": True, "consent_version": "v1"}) is True
    assert check_consent({"consent_given": True}) is False
    assert check_consent({"consent_given": "yes", "consent_version": "v1"}) is False
    assert check_consent({"consent_given": True, "consent_version": "  "}) is False
    assert check_consent(None) is False

    # RateLimiter
    rl = RateLimiter(max_per_minute=3)
    assert [rl.allow("a", 0.0) for _ in range(4)] == [True, True, True, False]
    assert rl.allow("b", 0.0) is True
    assert rl.allow("a", 59.0) is False
    assert rl.allow("a", 60.5) is True  # window slid past the first hits
    rl2 = RateLimiter(max_per_minute=1, max_clients=2)
    rl2.allow("x", 0.0)
    rl2.allow("y", 0.0)
    rl2.allow("z", 0.0)  # evicts "x"
    assert len(rl2._hits) == 2
    assert rl2.allow("x", 0.0) is True  # "x" was evicted, so it starts fresh

    # sanitize_text
    assert sanitize_text("  hello \x00\x07 world\n\tagain  ") == "hello world again"
    assert sanitize_text("abcdef", max_len=3) == "abc"
    assert sanitize_text(None) == ""
    assert sanitize_text("a" * 600) == "a" * 500
    assert sanitize_text("बेयरिंग  6205") == "बेयरिंग 6205"

    print("security self-test ok")
