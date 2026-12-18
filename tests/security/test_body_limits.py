"""Request body size limit: anything over 64 KB (65536 bytes) must return 413."""

from __future__ import annotations

from _sec import CONSENT, P

LIMIT = 65536


def _json_body_of_size(size: int) -> bytes:
    """A syntactically valid JSON object of exactly `size` bytes."""
    prefix = b'{"text":"'
    suffix = b'"}'
    return prefix + b"a" * (size - len(prefix) - len(suffix)) + suffix


def _assert_413(resp):
    assert resp.status_code == 413, resp.text[:300]
    body = resp.json()
    assert body["error"]["code"] == "payload_too_large"
    assert resp.headers.get("x-request-id")


def test_declared_oversize_body_is_413(sec_client):
    body = _json_body_of_size(LIMIT + 1)
    _assert_413(sec_client.post(f"{P}/parts/match", content=body,
                                headers={"content-type": "application/json"}))


def test_large_body_far_over_limit_is_413(sec_client):
    body = _json_body_of_size(1_000_000)
    _assert_413(sec_client.post(f"{P}/parts/match", content=body,
                                headers={"content-type": "application/json"}))


def test_body_exactly_at_limit_is_not_413(sec_client):
    """Boundary: 65536 bytes is allowed. It fails later on field length, not size."""
    body = _json_body_of_size(LIMIT)
    resp = sec_client.post(f"{P}/parts/match", content=body,
                           headers={"content-type": "application/json"})
    assert resp.status_code != 413
    assert resp.status_code == 400


def test_chunked_oversize_body_without_content_length_is_413(sec_client):
    """No Content-Length header: the limit must still be enforced while reading."""
    chunk = b"a" * 8192

    def stream():
        for _ in range(10):  # 80 KB total
            yield chunk

    resp = sec_client.post(f"{P}/parts/match", content=stream(),
                           headers={"content-type": "application/json"})
    _assert_413(resp)


def test_lying_content_length_is_still_413(sec_client):
    """Declared length is small but the real body is large: the streamed count wins."""
    body = _json_body_of_size(LIMIT + 5000)
    resp = sec_client.post(f"{P}/parts/match", content=body,
                           headers={"content-type": "application/json", "content-length": "10"})
    _assert_413(resp)


def test_oversize_csv_import_is_413(sec_client):
    rows = b"raw_name,qty\n" + b"bearing 6205,4\n" * 6000  # about 84 KB
    assert len(rows) > LIMIT
    resp = sec_client.post(f"{P}/stock/import", params={"supplier_id": "S-SEC-1"}, content=rows,
                           headers={"content-type": "text/csv", **CONSENT})
    _assert_413(resp)


def test_oversize_request_creation_is_413_not_partially_stored(sec_client, sec_store):
    body = _json_body_of_size(LIMIT + 1)
    before = len(sec_store.list("requests"))
    resp = sec_client.post(f"{P}/requests", content=body,
                           headers={"content-type": "application/json", "Idempotency-Key": "sec-size-0001",
                                    **CONSENT})
    _assert_413(resp)
    assert len(sec_store.list("requests")) == before
