"""Redis connection for RedisStore (store.py).

RedisStore talks to a small client protocol: watch, get, multi, set, exec, reset. This module
adapts redis-py to that protocol and builds a RedisStore from a standard redis:// (or rediss://)
URL. redis-py is imported only here, so store.py and the tests do not need it installed.

The adapter holds one pipeline at a time. RedisStore serialises its calls behind a lock, so
one adapter per store is safe within a process.
"""

from __future__ import annotations

import os
from typing import Any, Optional

from .store import RedisStore, StoreError, WatchError

DEFAULT_TIMEOUT_S = 5.0


class RedisPipelineClient:
    """redis-py client exposed through the RedisStore protocol."""

    def __init__(self, redis_module: Any, url: str, timeout: float = DEFAULT_TIMEOUT_S) -> None:
        self._redis_error = redis_module.exceptions.WatchError
        self._client = redis_module.Redis.from_url(
            url, socket_timeout=timeout, socket_connect_timeout=timeout
        )
        self._pipe: Optional[Any] = None

    def watch(self, key: str) -> None:
        self.reset()
        self._pipe = self._client.pipeline(transaction=True)
        self._pipe.watch(key)  # immediate mode until multi()

    def get(self, key: str) -> Any:
        if self._pipe is not None:
            return self._pipe.get(key)
        return self._client.get(key)

    def multi(self) -> None:
        self._require_pipe().multi()

    def set(self, key: str, value: str) -> None:
        self._require_pipe().set(key, value)

    def exec(self) -> Any:
        pipe = self._require_pipe()
        try:
            return pipe.execute()
        except self._redis_error as exc:
            raise WatchError(f"watched key changed: {exc}") from None
        finally:
            self._pipe = None

    def reset(self) -> None:
        pipe, self._pipe = self._pipe, None
        if pipe is not None:
            pipe.reset()

    def _require_pipe(self) -> Any:
        if self._pipe is None:
            raise StoreError("redis client: multi/set/exec called without watch()")
        return self._pipe


def open_redis_store(url: Optional[str] = None) -> RedisStore:
    """RedisStore over redis-py. URL defaults to env REDIS_URL, then KV_URL."""
    url = url or os.environ.get("REDIS_URL") or os.environ.get("KV_URL")
    if not url:
        raise ValueError("no Redis URL: set REDIS_URL or KV_URL")
    try:
        import redis
    except ImportError as exc:
        raise StoreError("redis package is not installed (pip install redis==5.2.1)") from exc
    return RedisStore(RedisPipelineClient(redis, url))
