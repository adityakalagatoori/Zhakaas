"""Consent gate on the request-creation path (CONTRACT.md section 7).

POST /api/v1/requests and POST /api/v1/stock/import only run when the client sends the header
`X-Consent: true`. Without it (or with any other value) the API answers 400 with code
`consent_required` and writes nothing. The gate runs before idempotency and body handling.
"""

from __future__ import annotations

import pytest

from _sec import FACTORY_ID, P, SUPPLIER_ID, idem

CONSENT_OK = {"X-Consent": "true"}
REQUEST_BODY = {"factory_id": FACTORY_ID, "part_query": "bearing 6205", "qty_needed": 2,
                "urgency": "line_down"}
SHEET = "name,qty,unit\nBearing 6205,4,nos\n"


def _assert_consent_required(resp) -> None:
    assert resp.status_code == 400, resp.text
    body = resp.json()
    assert set(body) == {"error"}
    assert body["error"]["code"] == "consent_required", body
    assert "X-Consent" in body["error"]["fields"]


# --------------------------------------------------------------- POST /requests

def test_request_without_consent_header_is_400(sec_client, sec_store):
    before = len(list(sec_store.list("requests")))
    resp = sec_client.post(f"{P}/requests", json=REQUEST_BODY, headers=idem("consent-none"))
    _assert_consent_required(resp)
    assert len(list(sec_store.list("requests"))) == before


@pytest.mark.parametrize("value", ["false", "yes", "1", "", "  ", "true;"])
def test_request_with_non_true_consent_is_400(sec_client, sec_store, value):
    before = len(list(sec_store.list("requests")))
    headers = {**idem("consent-bad"), "X-Consent": value}
    _assert_consent_required(sec_client.post(f"{P}/requests", json=REQUEST_BODY, headers=headers))
    assert len(list(sec_store.list("requests"))) == before


def test_request_consent_is_checked_before_idempotency_key(sec_client):
    # No Idempotency-Key and no consent: consent is the reason reported.
    _assert_consent_required(sec_client.post(f"{P}/requests", json=REQUEST_BODY))


def test_request_with_consent_is_created(sec_client):
    resp = sec_client.post(f"{P}/requests", json=REQUEST_BODY,
                           headers={**idem("consent-ok"), **CONSENT_OK})
    assert resp.status_code == 201, resp.text
    assert resp.json()["factory_id"] == FACTORY_ID


def test_request_consent_value_is_case_and_space_tolerant(sec_client):
    resp = sec_client.post(f"{P}/requests", json=REQUEST_BODY,
                           headers={**idem("consent-case"), "X-Consent": " TRUE "})
    assert resp.status_code == 201, resp.text


def test_consent_is_not_stored_on_the_request(sec_client):
    resp = sec_client.post(f"{P}/requests", json=REQUEST_BODY,
                           headers={**idem("consent-store"), **CONSENT_OK})
    assert resp.status_code == 201, resp.text
    assert "consent" not in resp.json()
    assert "x_consent" not in resp.json()


# --------------------------------------------------------------- POST /stock/import

def test_csv_import_without_consent_is_400(sec_client, sec_store):
    before = len(list(sec_store.list("stock")))
    resp = sec_client.post(f"{P}/stock/import", params={"supplier_id": SUPPLIER_ID},
                           content=SHEET.encode(), headers={"Content-Type": "text/csv"})
    _assert_consent_required(resp)
    assert len(list(sec_store.list("stock"))) == before


def test_json_import_without_consent_is_400(sec_client, sec_store):
    before = len(list(sec_store.list("stock")))
    resp = sec_client.post(f"{P}/stock/import",
                           json={"supplier_id": SUPPLIER_ID, "text": SHEET, "source": "sheet"})
    _assert_consent_required(resp)
    assert len(list(sec_store.list("stock"))) == before


def test_import_with_consent_is_stored(sec_client, sec_store):
    before = len(list(sec_store.list("stock")))
    resp = sec_client.post(f"{P}/stock/import", params={"supplier_id": SUPPLIER_ID},
                           content=SHEET.encode(),
                           headers={"Content-Type": "text/csv", **CONSENT_OK})
    assert resp.status_code == 200, resp.text
    assert len(list(sec_store.list("stock"))) > before


def test_json_import_with_consent_is_accepted(sec_client):
    resp = sec_client.post(f"{P}/stock/import", headers=CONSENT_OK,
                           json={"supplier_id": SUPPLIER_ID, "text": SHEET, "source": "sheet"})
    assert resp.status_code == 200, resp.text


def test_import_consent_checked_before_supplier_lookup(sec_client):
    resp = sec_client.post(f"{P}/stock/import", params={"supplier_id": "S-NOPE-9"},
                           content=SHEET.encode(), headers={"Content-Type": "text/csv"})
    _assert_consent_required(resp)


# --------------------------------------------------------------- CORS

def test_cors_preflight_allows_consent_header(sec_client):
    resp = sec_client.options(f"{P}/requests", headers={
        "Origin": "http://localhost:8000",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "x-consent,idempotency-key,content-type",
    })
    allowed = resp.headers.get("access-control-allow-headers", "").lower()
    assert "x-consent" in allowed
