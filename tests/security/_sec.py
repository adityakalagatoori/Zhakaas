"""Shared constants and helpers for the security suite (CONTRACT.md section 7).

Everything writes to a pytest tmp directory: SPARESETU_RUNTIME_DIR is pointed there and
STORE_BACKEND is forced to json, so the repo's data/runtime is never touched.
Factories and suppliers have no create route in the API (contract section 4), so they are
seeded straight into the JSON store; every other write goes through HTTP.
"""

from __future__ import annotations

import itertools
from pathlib import Path


P = "/api/v1"
CLUSTER_ID = "C-SEC-1"
FACTORY_ID = "F-SEC-1"
SUPPLIER_ID = "S-SEC-1"
PART_ID = "P-SEC-1"

# Fake identifiers. None belongs to a real person.
FAKE_AADHAAR = "2345 6789 0123"
FAKE_AADHAAR_DIGITS = "234567890123"
FAKE_AADHAAR_DASHED = "2345-6789-0123"
FAKE_PAN = "ABCPD1234E"
FAKE_MOBILE = "9876543210"
FAKE_MOBILE_INTL = "+91 98765 43210"
FAKE_MOBILE_DASHED = "98765-43210"
FAKE_EMAIL = "ravi.sharma.test@factory-example.in"

# Every plain-text form that must never show up unmasked in a response or on disk.
PII_VARIANTS = {
    "aadhaar": [FAKE_AADHAAR, FAKE_AADHAAR_DIGITS, FAKE_AADHAAR_DASHED],
    "pan": [FAKE_PAN],
    "mobile": [FAKE_MOBILE, "+919876543210", FAKE_MOBILE_INTL, FAKE_MOBILE_DASHED],
    "email": [FAKE_EMAIL],
}

_IDEM_COUNTER = itertools.count(1)


def idem(prefix: str = "sec-key") -> dict:
    """Fresh Idempotency-Key header value on every call."""
    return {"Idempotency-Key": f"{prefix}-{next(_IDEM_COUNTER):06d}"}


CONSENT = {"X-Consent": "true"}  # consent gate for POST /requests and POST /stock/import


def consented(prefix: str = "sec-key") -> dict:
    """Fresh Idempotency-Key plus the X-Consent header that POST /requests requires."""
    return {**idem(prefix), **CONSENT}


def scan_files(*roots) -> dict:
    """Map each file path under the given roots to its decoded text (binary-safe)."""
    out = {}
    for root in roots:
        if root is None or not Path(root).is_dir():
            continue
        for path in Path(root).rglob("*"):
            if path.is_file():
                out[str(path)] = path.read_bytes().decode("utf-8", errors="replace")
    return out


def find_plain(texts: dict, values: list) -> list:
    """Return (location, value) pairs where a value appears verbatim in a text blob."""
    hits = []
    for where, text in texts.items():
        for value in values:
            if value in text:
                hits.append((where, value))
    return hits
