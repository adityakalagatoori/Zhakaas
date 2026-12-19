"""RedisStore tests, offline. A small in-process fake stands in for Redis.

The fake follows Redis semantics that RedisStore relies on: WATCH records the key's version
per connection, EXEC is refused (WatchError) if the key changed since WATCH, and MULTI queues
SET until EXEC. Several fake clients can share one FakeRedisServer, so two stores see each
other's writes the way two serverless instances would.
"""

from __future__ import annotations

import json

import pytest

from backend.src.store import (
    COLLECTIONS,
    STATE_KEY,
    DuplicateError,
    RedisStore,
    StoreError,
    WatchError,
)


class FakeRedisServer:
    """Holds string values and a version counter per key. Shared by all fake clients."""

    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.versions: dict[str, int] = {}
        self.exec_calls = 0

    def bump(self, key: str) -> None:
        self.versions[key] = self.versions.get(key, 0) + 1


class FakeRedisClient:
    """One connection: get, set, watch, multi, exec, reset with redis-py-like behaviour."""

    def __init__(self, server: FakeRedisServer) -> None:
        self.server = server
        self._watched: dict[str, int] = {}
        self._queue: list[tuple[str, str]] | None = None

    def watch(self, key: str) -> None:
        self._watched[key] = self.server.versions.get(key, 0)

    def get(self, key: str):
        return self.server.values.get(key)

    def multi(self) -> None:
        self._queue = []

    def set(self, key: str, value: str) -> None:
        if self._queue is None:
            self._apply(key, value)
        else:
            self._queue.append((key, value))

    def exec(self):
        self.server.exec_calls += 1
        queue, self._queue = self._queue or [], None
        changed = any(self.server.versions.get(k, 0) != v for k, v in self._watched.items())
        self._watched = {}
        if changed:
            raise WatchError("watched key changed")
        for key, value in queue:
            self._apply(key, value)
        return [True] * len(queue)

    def reset(self) -> None:
        self._watched = {}
        self._queue = None

    def _apply(self, key: str, value: str) -> None:
        self.server.values[key] = value
        self.server.bump(key)


class ConflictingClient(FakeRedisClient):
    """Lets another writer commit between MULTI and EXEC, for the first `conflicts` attempts."""

    def __init__(self, server: FakeRedisServer, other: RedisStore, conflicts: int) -> None:
        super().__init__(server)
        self._other = other
        self._conflicts = conflicts

    def multi(self) -> None:
        if self._conflicts > 0:
            self._conflicts -= 1
            self._other.put("parts", {"id": f"P-RACE-{self._conflicts}", "canonical_name": "race"})
        super().multi()


def _store(server: FakeRedisServer, **kw) -> RedisStore:
    return RedisStore(FakeRedisClient(server), **kw)


def _state(server: FakeRedisServer) -> dict:
    return json.loads(server.values[STATE_KEY])


@pytest.fixture
def server() -> FakeRedisServer:
    return FakeRedisServer()


@pytest.fixture
def store(server) -> RedisStore:
    return _store(server)


# ----- same behaviour as the other stores -----

def test_put_get_round_trip_stores_one_json_document(store, server):
    doc = {"id": "F-001", "name": "श्री मेटल वर्क्स", "cluster_id": "C-1"}
    assert store.put("factories", doc) == doc
    assert store.get("factories", "F-001") == doc
    assert store.get("factories", "F-404") is None
    assert set(server.values) == {STATE_KEY}
    assert _state(server) == {"factories": {"F-001": doc}}


def test_reads_return_copies(store):
    store.put("factories", {"id": "F-001", "name": "A", "cluster_id": "C-1"})
    got = store.get("factories", "F-001")
    got["name"] = "mutated"
    assert store.get("factories", "F-001")["name"] == "A"


def test_list_and_query_sorted_and_filtered(store):
    store.put("factories", {"id": "F-002", "name": "Sai", "cluster_id": "C-2"})
    store.put("factories", {"id": "F-001", "name": "Shree", "cluster_id": "C-1"})
    store.put("factories", {"id": "F-003", "name": "Om", "cluster_id": "C-1"})
    assert [d["id"] for d in store.list("factories")] == ["F-001", "F-002", "F-003"]
    assert [d["id"] for d in store.list("factories", cluster_id="C-1")] == ["F-001", "F-003"]
    assert [d["id"] for d in store.query("factories", cluster_id="C-1")] == ["F-001", "F-003"]
    assert store.query("factories", cluster_id="C-9") == []


def test_create_is_create_if_absent(store):
    store.create("factories", {"id": "F-010", "name": "New", "cluster_id": "C-1"})
    with pytest.raises(DuplicateError):
        store.create("factories", {"id": "F-010", "name": "x"})
    assert store.get("factories", "F-010")["name"] == "New"


def test_delete(store):
    store.put("parts", {"id": "P-1", "canonical_name": "Bearing"})
    assert store.delete("parts", "P-1") is True
    assert store.delete("parts", "P-1") is False
    assert store.get("parts", "P-1") is None


def test_validation_rules_match_other_stores(store, server):
    with pytest.raises(ValueError):
        store.get("nope", "F-001")
    with pytest.raises(ValueError):
        store.list("nope")
    for bad_id in ["", "../x", "a/b", "-lead", "x" * 200, 5, None]:
        with pytest.raises(ValueError):
            store.get("factories", bad_id)
    with pytest.raises(ValueError):
        store.put("factories", ["not", "a", "dict"])
    with pytest.raises(ValueError):
        store.put("factories", {"name": "no id"})
    with pytest.raises(ValueError):
        store.put("factories", {"id": "F-9", "v": float("nan")})
    assert STATE_KEY not in server.values  # rejected writes never reach Redis


def test_nested_transact_inner_failure_undoes_only_inner_writes(store):
    def outer(s):
        s.put("parts", {"id": "P-2", "canonical_name": "Belt"})
        try:
            s.transact(lambda t: (t.put("parts", {"id": "P-3", "canonical_name": "Valve"}), 1 / 0))
        except ZeroDivisionError:
            pass

    store.transact(outer)
    assert store.get("parts", "P-2") is not None
    assert store.get("parts", "P-3") is None


# ----- two instances, one backend -----

def test_two_instances_sharing_one_backend_see_each_other(server):
    a = _store(server)
    b = _store(server)
    a.put("suppliers", {"id": "S-1", "name": "from A"})
    assert b.get("suppliers", "S-1")["name"] == "from A"
    b.put("suppliers", {"id": "S-2", "name": "from B"})
    assert [d["id"] for d in a.list("suppliers")] == ["S-1", "S-2"]
    a.delete("suppliers", "S-1")
    assert b.get("suppliers", "S-1") is None


def test_watch_conflict_is_retried_and_both_writes_survive(server):
    base = _store(server)
    base.put("parts", {"id": "P-0", "canonical_name": "base"})
    racer = _store(server)
    writer = RedisStore(ConflictingClient(server, racer, conflicts=2))
    exec_before = server.exec_calls
    writer.put("parts", {"id": "P-1", "canonical_name": "mine"})
    # 2 racer commits (one EXEC each, made inside the writer's MULTI) + writer: 2 refused, 1 accepted
    assert server.exec_calls - exec_before == 2 + 3
    ids = {d["id"] for d in base.list("parts")}
    assert ids == {"P-0", "P-1", "P-RACE-1", "P-RACE-0"}


def test_gives_up_with_store_error_after_five_attempts(server):
    racer = _store(server)
    writer = RedisStore(ConflictingClient(server, racer, conflicts=100))
    exec_before = server.exec_calls
    with pytest.raises(StoreError):
        writer.put("parts", {"id": "P-1", "canonical_name": "mine"})
    # 5 attempts: each one = a racer commit (1 EXEC) + a refused writer EXEC
    assert server.exec_calls - exec_before == 10
    ids = {d["id"] for d in racer.list("parts")}
    assert "P-1" not in ids
    assert len([i for i in ids if i.startswith("P-RACE-")]) == 5


# ----- transactions and rollback -----

def test_transact_failure_rolls_back_and_sends_nothing(store, server):
    store.put("factories", {"id": "F-001", "name": "original", "cluster_id": "C-1"})
    store.put("factories", {"id": "F-002", "name": "doomed", "cluster_id": "C-2"})
    before = dict(server.values)
    exec_before = server.exec_calls

    def failing(s):
        s.put("factories", {"id": "F-001", "name": "changed", "cluster_id": "C-1"})
        s.put("factories", {"id": "F-900", "name": "ghost", "cluster_id": "C-1"})
        s.delete("factories", "F-002")
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        store.transact(failing)
    assert store.get("factories", "F-001")["name"] == "original"
    assert store.get("factories", "F-900") is None
    assert store.get("factories", "F-002") is not None
    assert server.values == before  # nothing written
    assert server.exec_calls == exec_before  # no EXEC for a failed transaction


def test_transact_success_commits_once(store, server):
    exec_before = server.exec_calls
    result = store.transact(lambda s: (s.put("parts", {"id": "P-1", "canonical_name": "A"}),
                                       s.put("parts", {"id": "P-2", "canonical_name": "B"}))[0]["id"])
    assert result == "P-1"
    assert server.exec_calls == exec_before + 1
    assert {d["id"] for d in store.list("parts")} == {"P-1", "P-2"}


def test_transact_inside_store_with_nested_rollback(store):
    def outer(s):
        s.put("parts", {"id": "P-2", "canonical_name": "Belt"})
        with pytest.raises(RuntimeError):
            s.transact(lambda t: (t.put("parts", {"id": "P-3", "canonical_name": "Valve"}),
                                  (_ for _ in ()).throw(RuntimeError("inner"))))

    store.transact(outer)
    assert store.get("parts", "P-2") is not None
    assert store.get("parts", "P-3") is None


# ----- stored state -----

def test_empty_backend_reads_as_empty_store(store):
    assert store.list("clusters") == []
    assert store.get("clusters", "C-1") is None


def test_only_known_collections_are_stored(store, server):
    store.put("clusters", {"id": "C-1", "name": "MIDC"})
    assert set(_state(server)) <= set(COLLECTIONS)
    assert set(_state(server)) == {"clusters"}


def test_corrupt_state_raises_store_error_without_echoing_payload(server):
    server.values[STATE_KEY] = "{not json SECRET-PAYLOAD"
    store = _store(server)
    with pytest.raises(StoreError) as info:
        store.get("parts", "P-1")
    assert "SECRET-PAYLOAD" not in str(info.value)


def test_bytes_values_are_decoded(server):
    server.values[STATE_KEY] = json.dumps({"parts": {"P-1": {"id": "P-1", "canonical_name": "x"}}})
    server.values[STATE_KEY] = server.values[STATE_KEY].encode("utf-8")
    assert _store(server).get("parts", "P-1")["canonical_name"] == "x"


def test_max_attempts_must_be_positive(server):
    with pytest.raises(ValueError):
        RedisStore(FakeRedisClient(server), max_attempts=0)
