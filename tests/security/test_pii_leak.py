"""PII leak scan (contract section 7).

Fake Aadhaar-like, PAN-like, full 10-digit mobile and email values are sent through every
free-text input and seeded into a factory and a supplier. Then every JSON response and every
file under the runtime directory is scanned for the plain values. Masked forms are allowed.

Known gap (xfail, strict): factories and suppliers keep `contact_phone` in full on disk.
The contract masks it only in API responses (section 4), and the store does not mask at rest.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from _sec import (
    FACTORY_ID,
    FAKE_AADHAAR,
    FAKE_AADHAAR_DASHED,
    FAKE_AADHAAR_DIGITS,
    FAKE_EMAIL,
    FAKE_MOBILE,
    FAKE_MOBILE_DASHED,
    FAKE_MOBILE_INTL,
    FAKE_PAN,
    P,
    PII_VARIANTS,
    SUPPLIER_ID,
    find_plain,
    idem,
    scan_files,
)

REPO_RUNTIME = Path(__file__).resolve().parents[2] / "data" / "runtime"

ALL_VARIANTS = [v for values in PII_VARIANTS.values() for v in values]
AT_REST_VARIANTS = [v for kind in ("aadhaar", "pan", "email") for v in PII_VARIANTS[kind]]
MOBILE_VARIANTS = PII_VARIANTS["mobile"]


def _clean_request(**overrides) -> dict:
    body = {"factory_id": FACTORY_ID, "part_query": "bearing 6205", "qty_needed": 2,
            "urgency": "line_down"}
    body.update(overrides)
    return body


def _clean_stock(**overrides) -> dict:
    body = {"supplier_id": SUPPLIER_ID, "raw_name": "Bearing 6205 2RS", "qty_raw": "4",
            "unit_raw": "nos", "part_number_raw": "6205-2RS", "source": "app"}
    body.update(overrides)
    return body


def _pii_attempts() -> list:
    """(endpoint, method, body-or-params, headers) for every text field, each carrying PII."""
    cases = []
    for value in ALL_VARIANTS:
        cases.append(("POST", f"{P}/parts/match", {"text": value}, None))
        cases.append(("POST", f"{P}/stock", _clean_stock(raw_name=value), None))
        cases.append(("POST", f"{P}/stock", _clean_stock(part_number_raw=value), None))
        cases.append(("POST", f"{P}/stock", _clean_stock(spec_raw=value), None))
        cases.append(("POST", f"{P}/stock", _clean_stock(qty_raw=value), None))
        cases.append(("POST", f"{P}/stock", _clean_stock(unit_raw=value), None))
        cases.append(("POST", f"{P}/requests", _clean_request(part_query=value), idem()))
        cases.append(("POST", f"{P}/stock/import",
                      {"supplier_id": SUPPLIER_ID, "text": f"bearing 6205,2,{value}"}, None))
    return cases


@pytest.mark.parametrize("value", ALL_VARIANTS)
def test_pii_is_rejected_by_every_text_input(sec_client, value):
    """Each PII value is refused with 422, and the value is not echoed in the error."""
    for method, path, body, headers in _pii_attempts():
        if value not in str(body):
            continue
        resp = sec_client.request(method, path, json=body, headers=headers)
        assert resp.status_code == 422, f"{path} accepted PII: {resp.status_code} {resp.text[:200]}"
        assert value not in resp.text, f"{path} echoed PII in its error body"

    resp = sec_client.get(f"{P}/parts", params={"q": value})
    assert resp.status_code == 422, resp.text[:200]
    assert value not in resp.text


def test_pii_rejected_values_are_never_stored(sec_client, sec_runtime):
    for method, path, body, headers in _pii_attempts():
        sec_client.request(method, path, json=body, headers=headers)
    # Seeded factory/supplier documents legitimately hold contact_phone, so they are excluded.
    # Anything else containing a PII value means a rejected request was persisted.
    texts = {
        where: text for where, text in scan_files(sec_runtime).items()
        if not Path(where).relative_to(sec_runtime).as_posix().startswith(
            ("store/factories/", "store/suppliers/"))
    }
    assert texts, "no runtime files were written; scan would be vacuous"
    hits = find_plain(texts, ALL_VARIANTS)
    assert not hits, f"rejected PII was persisted: {hits}"


def test_api_responses_contain_no_plain_pii(sec_client):
    """Create a factory-side request and a supplier stock listing, then scan all read endpoints."""
    created = sec_client.post(f"{P}/requests", json=_clean_request(), headers=idem())
    assert created.status_code == 201, created.text
    rid = created.json()["id"]
    assert sec_client.post(f"{P}/stock", json=_clean_stock(), headers=None).status_code == 201

    bodies = []
    for path in (
        f"{P}/health", f"{P}/clusters", f"{P}/suppliers", f"{P}/parts",
        f"{P}/requests", f"{P}/requests/{rid}", f"{P}/metrics/ops", f"{P}/metrics/quality",
        f"{P}/suppliers?cluster_id=C-SEC-1",
    ):
        resp = sec_client.get(path)
        assert resp.status_code == 200, f"{path} -> {resp.status_code}"
        bodies.append((path, resp.text))
    for path, text in bodies:
        hits = find_plain({path: text}, ALL_VARIANTS)
        assert not hits, f"plain PII in response: {hits}"


def test_supplier_phone_is_masked_to_last_two_digits(sec_client):
    items = sec_client.get(f"{P}/suppliers").json()["items"]
    assert items, "seeded supplier missing"
    for item in items:
        if "contact_phone" in item:
            masked = item["contact_phone"]
            assert masked.startswith("*") and masked.endswith("10"), masked
            assert FAKE_MOBILE not in masked


def test_runtime_files_have_no_plain_aadhaar_pan_or_email(sec_client, sec_runtime):
    """Full API flow, including rejected PII attempts, then scan runtime plus repo data/runtime."""
    for method, path, body, headers in _pii_attempts():
        sec_client.request(method, path, json=body, headers=headers)
    sec_client.post(f"{P}/requests", json=_clean_request(), headers=idem())
    sec_client.post(f"{P}/stock", json=_clean_stock())

    texts = scan_files(sec_runtime, REPO_RUNTIME)
    assert texts, "no runtime files were written; scan would be vacuous"
    hits = find_plain(texts, AT_REST_VARIANTS)
    assert not hits, f"plain PII on disk: {hits}"


def test_mobile_only_persists_in_contact_phone_records(sec_client, sec_runtime):
    """Stricter, passing check: a full mobile may appear only in factory or supplier documents."""
    sec_client.post(f"{P}/requests", json=_clean_request(), headers=idem())
    sec_client.post(f"{P}/stock", json=_clean_stock())
    for value in ALL_VARIANTS:
        sec_client.post(f"{P}/parts/match", json={"text": value})
    texts = scan_files(sec_runtime)
    for where, value in find_plain(texts, MOBILE_VARIANTS):
        rel = Path(where).relative_to(sec_runtime).as_posix()
        assert rel.startswith("store/factories/") or rel.startswith("store/suppliers/"), (
            f"mobile {value!r} persisted outside contact_phone: {rel}")


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason=("Known gap: factories and suppliers store contact_phone in full on disk "
            "(data/runtime JSON). Contract section 4 masks it in API responses only, and "
            "section 7 says full phone numbers are not accepted. Store has no at-rest masking."),
)
def test_runtime_files_have_no_plain_mobile_at_rest(sec_store, sec_runtime):
    texts = scan_files(sec_runtime, REPO_RUNTIME)
    hits = find_plain(texts, MOBILE_VARIANTS)
    assert not hits, f"full mobile on disk: {hits}"
