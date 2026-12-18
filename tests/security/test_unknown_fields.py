"""Unknown body fields are REJECTED (contract section 7), not silently dropped.

Behaviour the code is asserted to have: StockIn, RequestIn, MatchIn, TransitionIn and
SheetImportJSON are pydantic models with extra="forbid", so an extra key gives a 400 whose
`fields` map names the offending key. The value is never echoed back.
Unknown query parameters are a different case: FastAPI ignores them (asserted below).
"""

from __future__ import annotations

from _sec import CONSENT, FACTORY_ID, FAKE_AADHAAR, FAKE_EMAIL, FAKE_PAN, P, SUPPLIER_ID, consented, idem


def _stock_body(**extra) -> dict:
    body = {"supplier_id": SUPPLIER_ID, "raw_name": "Bearing 6205", "qty_raw": "2", "source": "app"}
    body.update(extra)
    return body


def _count(store, collection: str) -> int:
    return len(store.list(collection))


def test_unknown_field_on_stock_is_rejected_and_named(sec_client, sec_store):
    before = _count(sec_store, "stock")
    resp = sec_client.post(f"{P}/stock", json=_stock_body(admin=True))
    assert resp.status_code == 400, resp.text
    err = resp.json()["error"]
    assert err["code"] == "unknown_field"  # edge_cases.json EC-074 expects unknown_field
    assert "admin" in err["fields"]
    assert _count(sec_store, "stock") == before  # nothing stored


def test_unknown_field_on_request_is_rejected_and_named(sec_client, sec_store):
    before = _count(sec_store, "requests")
    body = {"factory_id": FACTORY_ID, "part_query": "bearing 6205", "qty_needed": 2,
            "urgency": "line_down", "priority": "P0"}
    resp = sec_client.post(f"{P}/requests", json=body, headers=consented())
    assert resp.status_code == 400, resp.text
    assert "priority" in resp.json()["error"]["fields"]
    assert _count(sec_store, "requests") == before


def test_unknown_field_on_match_is_rejected(sec_client):
    resp = sec_client.post(f"{P}/parts/match", json={"text": "bearing 6205", "limit": 5})
    assert resp.status_code == 400
    assert "limit" in resp.json()["error"]["fields"]


def test_unknown_field_on_transition_is_rejected(sec_client):
    body = {"factory_id": FACTORY_ID, "part_query": "bearing 6205", "qty_needed": 1,
            "urgency": "planned"}
    rid = sec_client.post(f"{P}/requests", json=body, headers=consented()).json()["id"]
    resp = sec_client.post(f"{P}/requests/{rid}/transition",
                           json={"to": "cancelled", "actor": "ops", "status": "delivered"})
    assert resp.status_code == 400
    assert "status" in resp.json()["error"]["fields"]
    assert sec_client.get(f"{P}/requests/{rid}").json()["status"] != "delivered"


def test_unknown_field_on_sheet_import_json_is_rejected(sec_client):
    resp = sec_client.post(f"{P}/stock/import",
                           json={"supplier_id": SUPPLIER_ID, "text": "bearing 6205,2", "mode": "replace"},
                           headers=CONSENT)
    assert resp.status_code == 400
    assert "mode" in resp.json()["error"]["fields"]


def test_personal_identifier_as_unknown_key_is_rejected_without_echo(sec_client):
    """A key such as "aadhaar" is an unknown field, so it is rejected by name only."""
    resp = sec_client.post(f"{P}/stock", json=_stock_body(aadhaar=FAKE_AADHAAR))
    assert resp.status_code == 400
    assert "aadhaar" in resp.json()["error"]["fields"]
    assert FAKE_AADHAAR not in resp.text


def test_pan_and_email_keys_rejected(sec_client):
    resp = sec_client.post(f"{P}/requests",
                           json={"factory_id": FACTORY_ID, "part_query": "bearing 6205",
                                 "qty_needed": 1, "urgency": "planned",
                                 "pan": FAKE_PAN, "email": FAKE_EMAIL},
                           headers=consented())
    assert resp.status_code == 400
    fields = resp.json()["error"]["fields"]
    assert "pan" in fields and "email" in fields
    assert FAKE_PAN not in resp.text and FAKE_EMAIL not in resp.text


def test_unknown_query_parameter_is_ignored(sec_client):
    """Asserted behaviour: unknown query params are IGNORED (200), not rejected."""
    resp = sec_client.get(f"{P}/requests", params={"factory_id": FACTORY_ID, "debug": "1"})
    assert resp.status_code == 200
    assert "items" in resp.json()


def test_missing_required_field_is_400_with_field_name(sec_client):
    resp = sec_client.post(f"{P}/stock", json={"supplier_id": SUPPLIER_ID, "qty_raw": "2"})
    assert resp.status_code == 400
    assert "raw_name" in resp.json()["error"]["fields"]
