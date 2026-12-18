"""Rate limiting: 429 after the configured number of calls per client IP per minute."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.src import api, security

from _sec import P, consented, idem


def _client(app, ip: str = "testclient") -> TestClient:
    return TestClient(app, raise_server_exceptions=False, client=(ip, 50000))


def test_429_after_configured_limit(sec_store):
    app = api.create_app(sec_store, limiter=security.RateLimiter(max_per_minute=5))
    with _client(app) as client:
        for i in range(5):
            assert client.get(f"{P}/health").status_code == 200, f"call {i + 1} blocked early"
        resp = client.get(f"{P}/health")
        assert resp.status_code == 429, resp.text
        body = resp.json()
        assert body["error"]["code"] == "rate_limited"
        assert resp.headers.get("retry-after") == str(api.RATE_LIMIT_WINDOW_SECONDS)
        assert resp.headers.get("x-request-id")


def test_default_limit_is_120_per_minute(sec_store):
    app = api.create_app(sec_store)  # default limiter, no override
    with _client(app) as client:
        for i in range(api.RATE_LIMIT_REQUESTS):
            assert client.get(f"{P}/health").status_code == 200, f"call {i + 1} blocked early"
        assert client.get(f"{P}/health").status_code == 429


def test_limit_applies_to_post_writes_too(sec_store):
    app = api.create_app(sec_store, limiter=security.RateLimiter(max_per_minute=3))
    with _client(app) as client:
        for _ in range(3):
            client.post(f"{P}/parts/match", json={"text": "bearing 6205"})
        resp = client.post(f"{P}/requests", json={"factory_id": "F-SEC-1", "part_query": "x",
                                                  "qty_needed": 1, "urgency": "planned"},
                           headers=consented())
        assert resp.status_code == 429
        assert sec_store.list("requests") == []  # blocked before any write


def test_x_forwarded_for_cannot_bypass_limit(sec_store):
    app = api.create_app(sec_store, limiter=security.RateLimiter(max_per_minute=5))
    with _client(app) as client:
        for i in range(5):
            client.get(f"{P}/health", headers={"X-Forwarded-For": f"198.51.100.{i + 1}"})
        resp = client.get(f"{P}/health", headers={"X-Forwarded-For": "198.51.100.250"})
        assert resp.status_code == 429


def test_limit_is_per_client_ip(sec_store):
    limiter = security.RateLimiter(max_per_minute=3)
    app = api.create_app(sec_store, limiter=limiter)
    with _client(app, "203.0.113.10") as noisy:
        for _ in range(3):
            noisy.get(f"{P}/health")
        assert noisy.get(f"{P}/health").status_code == 429
    with _client(app, "203.0.113.20") as quiet:
        assert quiet.get(f"{P}/health").status_code == 200


@pytest.mark.parametrize("limit", [1, 2, 10])
def test_limiter_unit_window(limit):
    limiter = security.RateLimiter(max_per_minute=limit)
    results = [limiter.allow("198.51.100.9", 0.0) for _ in range(limit + 2)]
    assert results == [True] * limit + [False, False]
    assert limiter.allow("198.51.100.9", 61.0) is True  # window slid past
