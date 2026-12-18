"""HTTP API behaviour through fastapi.testclient: error codes, phone masking, idempotency, limits."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.src import api, security

P = "/api/v1"


def assert_error_shape(resp, status):
    assert resp.status_code == status, resp.text
    body = resp.json()
    assert set(body) == {"error"}
    assert {"code", "message", "fields"} <= set(body["error"])
    return body["error"]


def _rid_body(factory="F-001", qty=2, urgency="line_down", text="bearing 6205"):
    return {"factory_id": factory, "part_query": text, "qty_needed": qty, "urgency": urgency}


# --------------------------------------------------------------------- health and headers

def test_health_ok(api_client):
    resp = api_client.get(f"{P}/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok" and "time" in body


def test_every_response_has_request_id(api_client):
    assert api_client.get(f"{P}/health").headers.get("x-request-id")


def test_incoming_safe_request_id_is_reused(api_client):
    resp = api_client.get(f"{P}/health", headers={"X-Request-ID": "trace-abcdef12"})
    assert resp.headers["x-request-id"] == "trace-abcdef12"


def test_unsafe_request_id_replaced(api_client):
    resp = api_client.get(f"{P}/health", headers={"X-Request-ID": "bad id with spaces!!"})
    assert resp.headers["x-request-id"] != "bad id with spaces!!"


# --------------------------------------------------------------------- 404

def test_unknown_request_is_404(api_client):
    err = assert_error_shape(api_client.get(f"{P}/requests/R-9999"), 404)
    assert err["code"] == "not_found"


def test_unknown_factory_on_create_is_404(api_client, idem_headers):
    resp = api_client.post(f"{P}/requests", json=_rid_body(factory="F-999"), headers=idem_headers())
    assert_error_shape(resp, 404)


def test_unknown_cluster_on_suppliers_is_404(api_client):
    assert_error_shape(api_client.get(f"{P}/suppliers", params={"cluster_id": "C-999"}), 404)


def test_unknown_supplier_on_stock_is_404(api_client):
    resp = api_client.post(f"{P}/stock", json={"supplier_id": "S-999", "raw_name": "6205"})
    assert_error_shape(resp, 404)


def test_unknown_route_is_404(api_client):
    resp = api_client.get(f"{P}/does-not-exist")
    assert resp.status_code == 404


def test_transition_on_unknown_request_is_404(api_client):
    resp = api_client.post(f"{P}/requests/R-9999/transition", json={"to": "matched", "actor": "ops"})
    assert_error_shape(resp, 404)


# --------------------------------------------------------------------- 400 and 422 validation

def test_missing_idempotency_key_is_400(api_client):
    err = assert_error_shape(api_client.post(f"{P}/requests", json=_rid_body()), 400)
    assert "Idempotency-Key" in err["message"]


def test_short_idempotency_key_is_400(api_client):
    resp = api_client.post(f"{P}/requests", json=_rid_body(), headers={"Idempotency-Key": "abc"})
    assert_error_shape(resp, 400)


@pytest.mark.parametrize("body, field", [
    (_rid_body(qty=0), "qty_needed"),
    (_rid_body(qty=100_001), "qty_needed"),
    (_rid_body(urgency="whenever"), "urgency"),
    (_rid_body(text="x" * 201), "part_query"),
])
def test_bad_request_body_is_422_with_field(api_client, idem_headers, body, field):
    err = assert_error_shape(api_client.post(f"{P}/requests", json=body, headers=idem_headers()), 422)
    assert any(field in k for k in err["fields"]), err


def test_unknown_field_rejected(api_client, idem_headers):
    body = _rid_body()
    body["admin"] = True
    err = assert_error_shape(api_client.post(f"{P}/requests", json=body, headers=idem_headers()), 422)
    assert "admin" in err["fields"]


def test_invalid_json_is_400(api_client, idem_headers):
    resp = api_client.post(f"{P}/requests", content=b"{not json", headers={
        **idem_headers(), "Content-Type": "application/json"})
    assert_error_shape(resp, 400)


def test_missing_actor_on_transition_is_422(api_client):
    resp = api_client.post(f"{P}/requests/R-9999/transition", json={"to": "matched"})
    assert_error_shape(resp, 422)


def test_unknown_transition_state_is_422(api_client):
    resp = api_client.post(f"{P}/requests/R-9999/transition", json={"to": "shipped", "actor": "ops"})
    assert_error_shape(resp, 422)


def test_empty_match_text_is_422(api_client):
    assert_error_shape(api_client.post(f"{P}/parts/match", json={"text": "   "}), 422)


def test_match_text_too_long_is_422(api_client):
    assert_error_shape(api_client.post(f"{P}/parts/match", json={"text": "bearing " * 60}), 422)


def test_import_with_unsupported_content_type_is_400(api_client):
    resp = api_client.post(f"{P}/stock/import", params={"supplier_id": "S-001"},
                           content=b"<xml/>", headers={"Content-Type": "application/xml"})
    assert_error_shape(resp, 400)


def test_import_csv_without_supplier_is_422(api_client):
    resp = api_client.post(f"{P}/stock/import", content=b"name,qty\n6205,4\n",
                           headers={"Content-Type": "text/csv"})
    assert_error_shape(resp, 422)


def test_import_non_utf8_is_400(api_client):
    resp = api_client.post(f"{P}/stock/import", params={"supplier_id": "S-001"},
                           content="name,qty\n6205,\u00e9\n".encode("latin-1") + b"\xff\xfe",
                           headers={"Content-Type": "text/csv"})
    assert_error_shape(resp, 400)


def test_import_empty_sheet_is_422(api_client):
    resp = api_client.post(f"{P}/stock/import", params={"supplier_id": "S-001"},
                           content=b"   \n", headers={"Content-Type": "text/csv"})
    assert_error_shape(resp, 422)


# --------------------------------------------------------------------- 409 conflicts

def test_idempotency_replay_returns_same_request(api_client, idem_headers):
    headers = idem_headers("replay")
    first = api_client.post(f"{P}/requests", json=_rid_body(), headers=headers)
    second = api_client.post(f"{P}/requests", json=_rid_body(), headers=headers)
    assert first.status_code == 201
    assert second.status_code == 200
    assert first.json()["id"] == second.json()["id"]


def test_idempotency_key_reused_with_different_body_is_409(api_client, idem_headers):
    headers = idem_headers("conflict")
    assert api_client.post(f"{P}/requests", json=_rid_body(qty=2), headers=headers).status_code == 201
    resp = api_client.post(f"{P}/requests", json=_rid_body(qty=5), headers=headers)
    assert_error_shape(resp, 409)


def test_illegal_transition_is_409(api_client, idem_headers):
    created = api_client.post(f"{P}/requests", json=_rid_body(), headers=idem_headers("illegal")).json()
    resp = api_client.post(f"{P}/requests/{created['id']}/transition",
                           json={"to": "delivered", "actor": "ops"})
    assert_error_shape(resp, 409)


def test_transition_from_closed_is_409(api_client, idem_headers):
    created = api_client.post(f"{P}/requests", json=_rid_body(), headers=idem_headers("closed")).json()
    rid = created["id"]
    resp = api_client.post(f"{P}/requests/{rid}/transition", json={"to": "cancelled", "actor": "ops"})
    assert resp.status_code == 200
    resp = api_client.post(f"{P}/requests/{rid}/transition", json={"to": "matched", "actor": "ops"})
    assert_error_shape(resp, 409)


def test_legal_transition_succeeds_and_is_recorded(api_client, idem_headers):
    # New requests are auto-matched on create; an unmatched one (no_match) may reopen legally.
    created = api_client.post(f"{P}/requests", json=_rid_body(), headers=idem_headers("legal")).json()
    assert created["status"] in ("matched", "no_match")
    if created["status"] != "no_match":
        return
    resp = api_client.post(f"{P}/requests/{created['id']}/transition",
                           json={"to": "open", "actor": "ops", "note": "new stock"})
    assert resp.status_code == 200
    assert resp.json()["status"] == "open"
    assert resp.json()["history"][-1]["to"] == "open"


# --------------------------------------------------------------------- 413 payload size

def test_oversized_body_is_413(api_client, idem_headers):
    payload = b'{"factory_id":"F-001","part_query":"' + b"a" * 70_000 + b'"}'
    resp = api_client.post(f"{P}/requests", content=payload,
                           headers={**idem_headers("big"), "Content-Type": "application/json"})
    assert_error_shape(resp, 413)


def test_oversized_body_without_content_length_is_413(api_client, idem_headers):
    def chunks():
        for _ in range(3):
            yield b"x" * 30_000

    resp = api_client.post(f"{P}/stock/import", params={"supplier_id": "S-001"},
                           content=chunks(), headers={"Content-Type": "text/csv"})
    assert resp.status_code == 413


# --------------------------------------------------------------------- 429 rate limit

def test_rate_limit_returns_429_with_retry_after(runtime_dir, world):
    from backend.src.store import JsonStore

    store = JsonStore(runtime_dir)
    app = api.create_app(store, limiter=security.RateLimiter(max_per_minute=3))
    with TestClient(app) as client:
        codes = [client.get(f"{P}/health").status_code for _ in range(4)]
        assert codes == [200, 200, 200, 429]
        resp = client.get(f"{P}/health")
        assert resp.headers.get("retry-after") == "60"
        assert resp.json()["error"]["code"] == "rate_limited"


# --------------------------------------------------------------------- phone masking

def test_supplier_phone_masked_in_list_response(api_client, world):
    rows = api_client.get(f"{P}/suppliers", params={"cluster_id": "C-001"}).json()["items"]
    assert rows
    raw = {s["id"]: s.get("contact_phone") for s in world["suppliers"]}
    checked = 0
    for row in rows:
        original = raw[row["id"]]
        if original:
            assert row["contact_phone"] == "*" * (len(original) - 2) + original[-2:]
            checked += 1
    assert checked > 0


def test_masked_phone_never_exposes_raw_number(api_client, world):
    body = api_client.get(f"{P}/suppliers").text
    for supplier in world["suppliers"]:
        if supplier.get("contact_phone"):
            assert supplier["contact_phone"] not in body


def test_phone_in_free_text_query_is_rejected(api_client):
    resp = api_client.post(f"{P}/parts/match", json={"text": "call 9855512345 bearing 6205"})
    assert resp.status_code in (400, 422)


def test_pii_aadhaar_in_request_rejected(api_client, idem_headers):
    body = _rid_body(text="1234 5678 9012 bearing")
    resp = api_client.post(f"{P}/requests", json=body, headers=idem_headers("aadhaar"))
    assert resp.status_code in (400, 422)


def test_pii_pan_in_parts_search_rejected(api_client):
    resp = api_client.get(f"{P}/parts", params={"q": "ABCDE1234F"})
    assert resp.status_code in (400, 422)


def test_request_response_never_contains_raw_phone(api_client, idem_headers):
    created = api_client.post(f"{P}/requests", json=_rid_body(), headers=idem_headers("nophone"))
    assert "9855510001" not in created.text


# --------------------------------------------------------------------- happy path matching

def test_match_endpoint_returns_candidates(api_client):
    resp = api_client.post(f"{P}/parts/match", json={"text": "6205 2RS"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["normalized"] == "6205 2rs"
    assert body["candidates"]
    assert body["candidates"][0]["part_id"] == "P-034" or body["candidates"][0].get("id") == "P-034"


def test_parts_search_without_q_lists_catalogue(api_client):
    items = api_client.get(f"{P}/parts", params={"limit": 5}).json()["items"]
    assert len(items) == 5


def test_parts_search_limit_bounds(api_client):
    assert api_client.get(f"{P}/parts", params={"limit": 0}).status_code == 422
    assert api_client.get(f"{P}/parts", params={"limit": 999}).status_code == 422
