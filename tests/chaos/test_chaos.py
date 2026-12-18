"""Chaos tests: deliberately hostile inputs and failure modes.

Covers: corrupt JSON on disk, exceptions inside transact(), a simulated crash during a
JsonStore write, 10 MB free text, null bytes and emoji in part names, invalid quantities,
and concurrent duplicate idempotency keys.

Never touches data/runtime: every store lives under pytest's tmp_path.
Source files are not modified. Known source defects are marked xfail with the reason.
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.src import matcher
from backend.src import store as store_mod
from backend.src import workflow as wf
from backend.src.store import InMemoryStore, JsonStore, StoreError

T0 = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)


# ----------------------------------------------------------------------------- helpers

def _make_store(kind: str, root: Path):
    if kind == "json":
        return JsonStore(root)
    return InMemoryStore()


@pytest.fixture(params=["json", "memory"])
def any_store(request, tmp_path):
    return _make_store(request.param, tmp_path / "rt")


@pytest.fixture
def json_store(tmp_path):
    return JsonStore(tmp_path / "rt")


def _seed_factory(store, fid="F-001"):
    store.put("factories", {"id": fid, "name": "Buyer", "cluster_id": "C-001"})


def _snapshot(store, collection):
    return {d["id"]: d for d in store.list(collection)}


# ----------------------------------------------------------------------------- 1. corrupt JSON

def test_truncated_json_document_raises_store_error(json_store):
    """store.py documents that a corrupt file raises StoreError (it does not quarantine)."""
    json_store.put("factories", {"id": "F-100", "name": "Good", "cluster_id": "C-1"})
    path = json_store.root / "factories" / "F-100.json"
    full = path.read_text(encoding="utf-8")
    path.write_text(full[: len(full) // 2], encoding="utf-8")  # truncated mid-object

    with pytest.raises(StoreError, match="corrupt document"):
        json_store.get("factories", "F-100")


@pytest.mark.xfail(
    strict=True,
    reason="JsonStore._read only catches json.JSONDecodeError; a file with non-UTF-8 bytes raises "
           "UnicodeDecodeError from read_text() instead of the documented StoreError.",
)
def test_garbage_json_document_raises_store_error_not_other_exception(json_store):
    path = json_store.root / "parts"
    path.mkdir(parents=True, exist_ok=True)
    (path / "P-666.json").write_bytes(b"\x00\xff{not json")
    with pytest.raises(StoreError):
        json_store.get("parts", "P-666")


def test_corrupt_document_does_not_poison_other_reads(json_store):
    json_store.put("factories", {"id": "F-200", "name": "A", "cluster_id": "C-1"})
    json_store.put("factories", {"id": "F-201", "name": "B", "cluster_id": "C-1"})
    (json_store.root / "factories" / "F-200.json").write_text("{\"id\": \"F-200\", ", encoding="utf-8")

    # The healthy document is still readable and the process keeps working.
    assert json_store.get("factories", "F-201")["name"] == "B"
    json_store.put("factories", {"id": "F-202", "name": "C", "cluster_id": "C-1"})
    assert json_store.get("factories", "F-202")["name"] == "C"


def test_list_over_directory_with_corrupt_file_raises_store_error(json_store):
    json_store.put("factories", {"id": "F-300", "name": "A", "cluster_id": "C-1"})
    (json_store.root / "factories" / "F-301.json").write_text("[1, 2", encoding="utf-8")
    with pytest.raises(StoreError):
        json_store.list("factories")


# ----------------------------------------------------------------------------- 2. transact rollback

def test_exception_in_transact_rolls_back_every_write(any_store):
    s = any_store
    _seed_factory(s, "F-001")
    _seed_factory(s, "F-002")
    s.put("parts", {"id": "P-1", "canonical_name": "Bearing 6205"})
    before_factories = _snapshot(s, "factories")
    before_parts = _snapshot(s, "parts")

    def body(tx):
        tx.put("factories", {"id": "F-001", "name": "CHANGED", "cluster_id": "C-9"})  # update
        tx.create("factories", {"id": "F-003", "name": "Ghost", "cluster_id": "C-1"})  # insert
        tx.delete("factories", "F-002")                                                # delete
        tx.put("parts", {"id": "P-2", "canonical_name": "Valve"})                      # insert
        tx.put("parts", {"id": "P-1", "canonical_name": "MUTATED"})                    # update
        raise RuntimeError("injected failure after writes")

    with pytest.raises(RuntimeError, match="injected failure"):
        s.transact(body)

    assert _snapshot(s, "factories") == before_factories
    assert _snapshot(s, "parts") == before_parts
    assert s.get("factories", "F-003") is None


def test_base_exception_in_transact_also_rolls_back(any_store):
    s = any_store
    _seed_factory(s, "F-010")

    def body(tx):
        tx.put("factories", {"id": "F-010", "name": "half", "cluster_id": "C-1"})
        raise KeyboardInterrupt()

    with pytest.raises(KeyboardInterrupt):
        s.transact(body)
    assert s.get("factories", "F-010")["name"] == "Buyer"


def test_transact_rollback_after_partial_failure_leaves_store_usable(any_store):
    s = any_store
    _seed_factory(s, "F-020")
    with pytest.raises(ZeroDivisionError):
        s.transact(lambda tx: (tx.put("parts", {"id": "P-30", "canonical_name": "x"}), 1 / 0)[1])
    assert s.get("parts", "P-30") is None
    # A later clean transaction still commits normally.
    assert s.transact(lambda tx: tx.put("parts", {"id": "P-31", "canonical_name": "y"})["id"]) == "P-31"
    assert s.get("parts", "P-31") is not None


# ----------------------------------------------------------------------------- 3. crash mid-write

def test_crash_during_fsync_keeps_old_document_intact(json_store, monkeypatch):
    """Simulate the process dying after the temp file is written but before os.replace."""
    json_store.put("factories", {"id": "F-400", "name": "Original", "cluster_id": "C-1"})
    target = json_store.root / "factories" / "F-400.json"
    original_bytes = target.read_bytes()

    class SimulatedKill(BaseException):
        pass

    def die(fd):
        raise SimulatedKill()

    monkeypatch.setattr(store_mod.os, "fsync", die)
    with pytest.raises(SimulatedKill):
        json_store.put("factories", {"id": "F-400", "name": "Replacement", "cluster_id": "C-1"})

    monkeypatch.undo()
    assert target.read_bytes() == original_bytes          # old version, byte for byte
    assert json.loads(target.read_text(encoding="utf-8"))["name"] == "Original"
    # The failed attempt's temp file was cleaned up, so no half-written artefacts remain.
    assert not list((json_store.root / "factories").glob("*.tmp"))


def test_crash_before_replace_never_exposes_partial_new_file(json_store, monkeypatch):
    json_store.put("factories", {"id": "F-401", "name": "Before", "cluster_id": "C-1"})
    target = json_store.root / "factories" / "F-401.json"

    def replace_fails(src, dst):
        # The temp file exists and is complete; the rename never happens.
        assert Path(src).exists()
        raise OSError("simulated power loss before rename")

    monkeypatch.setattr(store_mod.os, "replace", replace_fails)
    with pytest.raises(OSError):
        json_store.put("factories", {"id": "F-401", "name": "After", "cluster_id": "C-1"})
    monkeypatch.undo()

    # Reader sees the complete old document, never a truncated new one.
    assert json.loads(target.read_text(encoding="utf-8"))["name"] == "Before"
    assert not list((json_store.root / "factories").glob(".F-401.*.tmp"))


def test_os_replace_is_atomic_on_same_directory_target(tmp_path):
    """os.replace over an existing file: a reader sees old or new, never a mix."""
    target = tmp_path / "doc.json"
    target.write_text(json.dumps({"v": "old" * 1000}), encoding="utf-8")
    tmp = tmp_path / ".doc.json.tmp"
    tmp.write_text(json.dumps({"v": "new" * 1000}), encoding="utf-8")
    os.replace(tmp, target)
    loaded = json.loads(target.read_text(encoding="utf-8"))
    assert loaded["v"] in ("new" * 1000,)
    assert not tmp.exists()


# ----------------------------------------------------------------------------- 4. huge input

TEN_MB = "bearing 6205 " * (10 * 1024 * 1024 // 13 + 1)


def test_match_text_10mb_is_capped_and_fast():
    parts = [SimpleNamespace(id="P-1", canonical_name="Bearing 6205", part_number="6205", aliases=[], spec={})]
    start = time.perf_counter()
    results = matcher.match_text(TEN_MB, parts)
    elapsed = time.perf_counter() - start
    assert elapsed < 10, f"match_text took {elapsed:.1f}s on 10 MB input"
    assert isinstance(results, list)


@pytest.mark.xfail(
    strict=True,
    reason="normalize() has no length cap: it processes the full 10 MB string and returns "
           "an unbounded result. Only match_text() truncates (to MAX_QUERY_CHARS).",
)
def test_normalize_10mb_truncates_or_rejects():
    start = time.perf_counter()
    try:
        out = matcher.normalize(TEN_MB)
    except ValueError:
        return  # rejecting is an acceptable outcome
    elapsed = time.perf_counter() - start
    assert elapsed < 10, f"normalize took {elapsed:.1f}s"
    assert len(out) <= matcher.MAX_QUERY_CHARS * 2, f"normalize returned {len(out)} chars"


# ----------------------------------------------------------------------------- 5. null byte and emoji

@pytest.mark.parametrize("name", [
    "Bea\x00ring 6205",
    "\x00",
    "Bearing 🔩 6205 ⚙️",
    "🔧🔩⚙️🛠️ " * 20,
    "मोटर\u200d 🚀 \x00 motor",
])
def test_normalize_survives_null_bytes_and_emoji(name):
    out = matcher.normalize(name)
    assert isinstance(out, str)
    assert "\x00" not in out


def test_match_text_with_null_byte_and_emoji_part_names_does_not_raise():
    parts = [
        SimpleNamespace(id="P-N1", canonical_name="Bea\x00ring 6205 🔩", part_number="6205\x00",
                        aliases=["बेअरिंग\x00", "🔩🔩🔩"], spec={}),
        SimpleNamespace(id="P-N2", canonical_name="Valve 🚰", part_number=None, aliases=None, spec={}),
    ]
    results = matcher.match_text("bearing 6205 \x00 🔩", parts)
    for _part, score, notes in results:
        assert 0.0 <= score <= 1.0
        assert isinstance(notes, list)


def test_store_rejects_null_byte_and_emoji_ids(json_store):
    for bad in ["P-1\x00", "P-🔩", "\x00P-1", "P-1/../x"]:
        with pytest.raises(ValueError):
            json_store.put("parts", {"id": bad, "canonical_name": "ok"})
    assert json_store.list("parts") == []


def test_store_round_trips_emoji_and_null_byte_in_document_body(json_store):
    doc = {"id": "P-EMO", "canonical_name": "Bearing 🔩 \x00 मोटर", "aliases": ["⚙️"]}
    json_store.put("parts", doc)
    got = json_store.get("parts", "P-EMO")
    assert got["canonical_name"] == doc["canonical_name"]
    assert got["aliases"] == ["⚙️"]


# ----------------------------------------------------------------------------- 6. qty 0 and negative

@pytest.mark.parametrize("qty", [0, -1, -999])
def test_create_request_rejects_zero_and_negative_qty(any_store, qty):
    s = any_store
    _seed_factory(s)
    with pytest.raises(wf.InvalidInput):
        wf.create_request(s, factory_id="F-001", part_query="bearing 6205", qty_needed=qty,
                          urgency="line_down", idempotency_key=f"qty-{qty}", now=T0)
    assert s.list("requests") == []
    assert s.list("idempotency") == []


def test_create_request_rejects_bool_and_float_qty(any_store):
    s = any_store
    _seed_factory(s)
    for bad in (True, 2.0, "3"):
        with pytest.raises(wf.InvalidInput):
            wf.create_request(s, factory_id="F-001", part_query="bearing", qty_needed=bad,
                              urgency="line_down", idempotency_key=f"bad-{bad!r}", now=T0)


# ----------------------------------------------------------------------------- 7. concurrent idempotency

@pytest.mark.parametrize("kind", ["json", "memory"])
def test_ten_threads_same_idempotency_key_create_exactly_one_request(kind, tmp_path):
    s = _make_store(kind, tmp_path / "rt")
    _seed_factory(s, "F-777")

    n = 10
    barrier = threading.Barrier(n)
    results: list = []
    errors: list[BaseException] = []
    lock = threading.Lock()

    def worker():
        barrier.wait()
        try:
            req = wf.create_request(s, factory_id="F-777", part_query="bearing 6205", qty_needed=2,
                                    urgency="line_down", idempotency_key="same-key-xyz", now=T0)
            with lock:
                results.append(req["id"])
        except BaseException as exc:  # collected and asserted below
            with lock:
                errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)

    assert not errors, f"workers raised: {errors!r}"
    assert len(results) == n
    assert len(set(results)) == 1, f"expected one request id, got {set(results)}"
    assert len(s.list("requests")) == 1
    assert len(s.list("idempotency")) == 1


def test_concurrent_distinct_keys_each_create_one_request(tmp_path):
    s = JsonStore(tmp_path / "rt")
    _seed_factory(s, "F-778")
    n = 10
    barrier = threading.Barrier(n)

    def worker(i):
        barrier.wait()
        wf.create_request(s, factory_id="F-778", part_query="bearing 6205", qty_needed=1,
                          urgency="planned", idempotency_key=f"key-{i:03d}", now=T0)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    assert len(s.list("requests")) == n
