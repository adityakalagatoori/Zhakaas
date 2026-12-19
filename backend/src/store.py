"""SpareSetu storage layer (CONTRACT.md section 5).

Interface (all implementations):
    get(collection, id)            -> dict | None
    put(collection, doc)           -> dict          (upsert; doc needs an "id")
    create(collection, doc)        -> dict          (create-if-absent; DuplicateError otherwise)
    delete(collection, id)         -> bool
    list(collection)               -> list[dict]    (sorted by id)
    query(collection, **filters)   -> list[dict]    (equality match on top-level fields)
    transact(fn)                   -> whatever fn returns; rolls back on exception

Implementations:
    JsonStore      one JSON file per document: <root>/<collection>/<id>.json (local default)
    InMemoryStore  dict-backed, for tests
    DynamoStore    AWS single table, see dynamo_store.py
    RedisStore     whole state as one JSON document in Redis, optimistic WATCH/MULTI/EXEC

Documents are plain dicts. Every read returns a fresh copy, so callers cannot mutate
stored state by accident.

Run `python store.py` for a self-test.
"""

from __future__ import annotations

import abc
import contextlib
import copy
import json
import os
import re
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional, TypeVar

COLLECTIONS: frozenset[str] = frozenset(
    {"clusters", "factories", "suppliers", "parts", "stock",
     "requests", "offers", "idempotency", "audit",
     "pool_pledges", "pool_loans"}
)

# Ids are filesystem- and key-safe: start with alnum, then letters, digits, dot, dash, underscore.
_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")

T = TypeVar("T")
_Entry = tuple[str, str, Optional[dict]]  # (collection, id, previous document or None)


class StoreError(RuntimeError):
    """Storage-level failure (corrupt file, backend error)."""


class WatchError(Exception):
    """An optimistic-lock conflict: the watched key changed before EXEC. RedisStore retries it.

    redis_store.py maps redis.exceptions.WatchError to this class.
    """


class DuplicateError(ValueError):
    """create() was called for an id that already exists."""


def _check_collection(collection: Any) -> None:
    if collection not in COLLECTIONS:
        raise ValueError(f"unknown collection: {collection!r}")


def _check_id(id_: Any) -> None:
    if not isinstance(id_, str) or not _ID_RE.fullmatch(id_):
        raise ValueError(f"invalid id: {id_!r}")


def _check_doc(doc: Any) -> str:
    """Validate a document and return its id."""
    if not isinstance(doc, dict):
        raise ValueError("document must be a dict")
    id_ = doc.get("id")
    _check_id(id_)
    try:
        json.dumps(doc, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"document is not JSON-serialisable: {exc}") from exc
    return id_


def _sorted(docs: list[dict]) -> list[dict]:
    return sorted(docs, key=lambda d: d["id"])


def _call_tx(fn: Callable[..., Any], store: "Store") -> Any:
    """Call a transaction body: fn(store) if it takes an argument, fn() otherwise."""
    import inspect

    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        return fn(store)
    takes_arg = any(
        p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD, p.VAR_POSITIONAL) for p in params.values()
    )
    return fn(store) if takes_arg else fn()


class Store(abc.ABC):
    """Repository interface. Subclasses implement the four backend hooks below.

    Thread safety: every public call holds a re-entrant lock, so a transact() body may call
    other store methods freely. Transactions roll back by replaying a journal of previous
    document states in reverse. This is compensation, not a database lock: a process crash
    mid-rollback can leave partial state. DynamoStore has the same limitation.
    """

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._journals: list[list[_Entry]] = []

    # ----- backend hooks (called with the lock held) -----
    @abc.abstractmethod
    def _read(self, collection: str, id_: str) -> Optional[dict]:
        """Return a fresh copy of the document, or None."""

    @abc.abstractmethod
    def _write(self, collection: str, id_: str, doc: dict) -> None:
        """Upsert the document."""

    @abc.abstractmethod
    def _remove(self, collection: str, id_: str) -> None:
        """Delete the document if present. Must not raise when it is missing."""

    @abc.abstractmethod
    def _scan(self, collection: str) -> list[dict]:
        """Return fresh copies of every document in the collection."""

    def _create_raw(self, collection: str, id_: str, doc: dict) -> bool:
        """Write only if absent. Return False when the id already exists."""
        if self._read(collection, id_) is not None:
            return False
        self._write(collection, id_, doc)
        return True

    # ----- journal and transactions -----
    def _journal(self, collection: str, id_: str, prev: Optional[dict]) -> None:
        if self._journals:
            self._journals[-1].append((collection, id_, prev))

    def _rollback(self, frame: list[_Entry], exc: BaseException) -> None:
        failures: list[Exception] = []
        for collection, id_, prev in reversed(frame):
            try:
                if prev is None:
                    self._remove(collection, id_)
                else:
                    self._write(collection, id_, prev)
            except Exception as err:  # keep restoring the remaining entries
                failures.append(err)
        if failures:
            exc.add_note(f"rollback incomplete: {len(failures)} step(s) failed, first: {failures[0]!r}")

    def transact(self, fn: Callable[["Store"], T]) -> T:
        """Run fn(store). If fn raises, undo every write it made and re-raise.

        Nested transact calls are supported: a failed inner call undoes only its own writes,
        and on success its journal is folded into the enclosing transaction.
        """
        if not callable(fn):
            raise TypeError("transact() needs a callable")
        with self._lock:
            frame: list[_Entry] = []
            self._journals.append(frame)
            try:
                result = _call_tx(fn, self)
            except BaseException as exc:
                self._journals.pop()
                self._rollback(frame, exc)
                raise
            self._journals.pop()
            if self._journals:
                self._journals[-1].extend(frame)
            return result

    # ----- public API -----
    def get(self, collection: str, id_: str) -> Optional[dict]:
        _check_collection(collection)
        _check_id(id_)
        with self._lock:
            return self._read(collection, id_)

    def put(self, collection: str, *args: Any) -> dict:
        """put(collection, doc) or put(collection, id, doc). The id must match doc["id"] if both are given."""
        _check_collection(collection)
        if len(args) == 1:
            doc = args[0]
            id_ = _check_doc(doc)
        elif len(args) == 2:
            id_, doc = args
            _check_id(id_)
            if isinstance(doc, dict) and doc.get("id", id_) != id_:
                raise ValueError("put(): id argument does not match doc['id']")
            if isinstance(doc, dict):
                doc = {**doc, "id": id_}
            id_ = _check_doc(doc)
        else:
            raise TypeError("put() takes (collection, doc) or (collection, id, doc)")
        with self._lock:
            prev = self._read(collection, id_)
            self._write(collection, id_, doc)
            self._journal(collection, id_, prev)
        return copy.deepcopy(doc)

    def create(self, collection: str, doc: dict) -> dict:
        _check_collection(collection)
        id_ = _check_doc(doc)
        with self._lock:
            if not self._create_raw(collection, id_, doc):
                raise DuplicateError(f"{collection}/{id_} already exists")
            self._journal(collection, id_, None)
        return copy.deepcopy(doc)

    def delete(self, collection: str, id_: str) -> bool:
        _check_collection(collection)
        _check_id(id_)
        with self._lock:
            prev = self._read(collection, id_)
            if prev is None:
                return False
            self._remove(collection, id_)
            self._journal(collection, id_, prev)
            return True

    def list(self, collection: str, **filters: Any) -> list[dict]:
        """All documents in a collection, optionally filtered by top-level equality."""
        _check_collection(collection)
        with self._lock:
            docs = _sorted(self._scan(collection))
        if not filters:
            return docs
        return [d for d in docs if all(d.get(k) == v for k, v in filters.items())]

    def query(self, collection: str, /, **filters: Any) -> list[dict]:
        """Documents whose top-level fields equal every given filter value."""
        _check_collection(collection)
        with self._lock:
            docs = self._scan(collection)
        return [d for d in _sorted(docs) if all(d.get(k) == v for k, v in filters.items())]


class InMemoryStore(Store):
    """Dict-backed store for tests. Nothing touches disk."""

    def __init__(self) -> None:
        super().__init__()
        self._data: dict[str, dict[str, dict]] = {c: {} for c in COLLECTIONS}

    def _read(self, collection: str, id_: str) -> Optional[dict]:
        doc = self._data[collection].get(id_)
        return None if doc is None else copy.deepcopy(doc)

    def _write(self, collection: str, id_: str, doc: dict) -> None:
        self._data[collection][id_] = copy.deepcopy(doc)

    def _remove(self, collection: str, id_: str) -> None:
        self._data[collection].pop(id_, None)

    def _scan(self, collection: str) -> list[dict]:
        return [copy.deepcopy(d) for d in self._data[collection].values()]


class JsonStore(Store):
    """One JSON file per document: <root>/<collection>/<id>.json.

    Writes go to a temp file in the same directory, are fsynced, then moved into place with
    os.replace, so a reader never sees a half-written document.
    """

    def __init__(self, root_dir: str | os.PathLike) -> None:
        super().__init__()
        self.root = Path(root_dir)
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, collection: str, id_: str) -> Path:
        return self.root / collection / f"{id_}.json"

    def _read(self, collection: str, id_: str) -> Optional[dict]:
        path = self._path(collection, id_)
        try:
            text = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except UnicodeDecodeError:
            # Do not echo the exception: its message can include bytes from the file.
            raise StoreError(f"corrupt document {path}: not valid UTF-8") from None
        try:
            return json.loads(text)
        except ValueError as exc:  # json.JSONDecodeError is a ValueError subclass
            raise StoreError(f"corrupt document {path}: {exc}") from exc

    def _write(self, collection: str, id_: str, doc: dict) -> None:
        directory = self.root / collection
        directory.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True)
        fd, tmp_name = tempfile.mkstemp(dir=directory, prefix=f".{id_}.", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(payload)
                fh.flush()
                os.fsync(fh.fileno())
            _replace_with_retry(tmp_name, self._path(collection, id_))
        except BaseException:
            with contextlib.suppress(FileNotFoundError):
                os.unlink(tmp_name)
            raise

    def _remove(self, collection: str, id_: str) -> None:
        with contextlib.suppress(FileNotFoundError):
            self._path(collection, id_).unlink()

    def _scan(self, collection: str) -> list[dict]:
        directory = self.root / collection
        if not directory.is_dir():
            return []
        docs: list[dict] = []
        for path in directory.glob("*.json"):
            doc = self._read(collection, path.stem)
            if doc is not None:
                docs.append(doc)
        return docs


def _replace_with_retry(src: str, dst: Path, attempts: int = 5) -> None:
    """os.replace, retried briefly: on Windows a reader can hold the target open."""
    for attempt in range(attempts):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(0.05 * (attempt + 1))


# ----- Redis -----
STATE_KEY = "sparesetu:state"


def _empty_state() -> dict[str, dict[str, dict]]:
    return {c: {} for c in COLLECTIONS}


class RedisStore(InMemoryStore):
    """The whole store as one JSON document under the key STATE_KEY.

    Every public call runs one optimistic cycle against the client:
      reads:  GET the document, answer from the in-memory copy.
      writes: WATCH the key, GET it, apply the change to the in-memory copy (InMemoryStore
              logic, including transact() journal and rollback), then MULTI / SET / EXEC.
              A WatchError (another writer committed first) restarts the cycle from a fresh
              read, up to max_attempts times, then StoreError is raised.
    If the body of a transact() raises, nothing is sent: the working copy is discarded.

    Because transact() bodies can run more than once after a conflict, they must not have
    side effects outside the store.

    `client` implements: watch(key), get(key), multi(), set(key, value), exec(), reset().
    redis_store.py provides it over redis-py; tests use an in-process fake.
    """

    def __init__(self, client: Any, key: str = STATE_KEY, max_attempts: int = 5) -> None:
        super().__init__()
        if max_attempts < 1:
            raise ValueError("max_attempts must be at least 1")
        self._client = client
        self._key = key
        self._max_attempts = max_attempts
        self._active = False  # True while an operation's working copy is loaded

    # ----- state document -----
    def _load(self) -> dict[str, dict[str, dict]]:
        raw = self._client.get(self._key)
        if raw is None:
            return _empty_state()
        if isinstance(raw, bytes):
            try:
                raw = raw.decode("utf-8")
            except UnicodeDecodeError:
                raise StoreError("corrupt state in redis: not valid UTF-8") from None
        try:
            data = json.loads(raw)
        except ValueError:
            raise StoreError("corrupt state in redis: not valid JSON") from None  # do not echo the payload
        if not isinstance(data, dict):
            raise StoreError("corrupt state in redis: top level is not an object")
        state = _empty_state()
        for collection, docs in data.items():
            if collection not in COLLECTIONS or not isinstance(docs, dict):
                raise StoreError("corrupt state in redis: unexpected collection")
            state[collection] = docs
        return state

    def _dump(self) -> str:
        populated = {c: docs for c, docs in self._data.items() if docs}
        return json.dumps(populated, ensure_ascii=False, sort_keys=True, allow_nan=False)

    def _reset_client(self) -> None:
        try:
            self._client.reset()
        except Exception:  # the connection is being abandoned; keep the original error
            pass

    # ----- one optimistic cycle -----
    def _run(self, op: Callable[[], T], *, write: bool) -> T:
        with self._lock:
            if self._active:  # nested call from inside transact(): work on the current copy
                return op()
            for _attempt in range(self._max_attempts):
                if write:
                    self._client.watch(self._key)
                try:
                    self._data = self._load()
                    self._active = True
                    result = op()
                    if write:
                        self._client.multi()
                        self._client.set(self._key, self._dump())
                        self._client.exec()
                    return result
                except WatchError:
                    self._reset_client()
                    continue
                except BaseException:
                    self._reset_client()
                    raise
                finally:
                    self._active = False
                    self._data = _empty_state()
            raise StoreError(
                f"redis state changed under {self._max_attempts} concurrent writes; giving up"
            )

    # ----- public API: same signatures and validation as Store -----
    def get(self, collection: str, id_: str) -> Optional[dict]:
        return self._run(lambda: Store.get(self, collection, id_), write=False)

    def list(self, collection: str, **filters: Any) -> list[dict]:
        return self._run(lambda: Store.list(self, collection, **filters), write=False)

    def query(self, collection: str, /, **filters: Any) -> list[dict]:
        return self._run(lambda: Store.query(self, collection, **filters), write=False)

    def put(self, collection: str, *args: Any) -> dict:
        return self._run(lambda: Store.put(self, collection, *args), write=True)

    def create(self, collection: str, doc: dict) -> dict:
        return self._run(lambda: Store.create(self, collection, doc), write=True)

    def delete(self, collection: str, id_: str) -> bool:
        return self._run(lambda: Store.delete(self, collection, id_), write=True)

    def transact(self, fn: Callable[["Store"], T]) -> T:
        return self._run(lambda: Store.transact(self, fn), write=True)


# ----- singleton -----
_STORE: Optional[Store] = None
_STORE_LOCK = threading.Lock()


def default_runtime_dir() -> Path:
    """<repo>/data/runtime, where backend/src/store.py lives two levels down."""
    return Path(__file__).resolve().parents[2] / "data" / "runtime"


def _build_store_from_env() -> Store:
    backend = (os.environ.get("STORE_BACKEND") or "json").strip().lower()
    if backend == "json":
        root = os.environ.get("SPARESETU_RUNTIME_DIR") or default_runtime_dir()
        return JsonStore(root)
    if backend == "dynamo":
        if __package__:
            from .dynamo_store import DynamoStore
        else:
            from dynamo_store import DynamoStore
        table = os.environ.get("SPARESETU_TABLE", "sparesetu")
        region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "ap-south-1"
        return DynamoStore(table, region)
    raise ValueError(f"unknown STORE_BACKEND: {backend!r} (expected 'json' or 'dynamo')")


def get_store() -> Store:
    """Process-wide store chosen by env STORE_BACKEND (json default, dynamo optional)."""
    global _STORE
    with _STORE_LOCK:
        if _STORE is None:
            _STORE = _build_store_from_env()
        return _STORE


def reset_store() -> None:
    """Drop the cached singleton. Used by tests."""
    global _STORE
    with _STORE_LOCK:
        _STORE = None


# ----- self-test -----
def _self_check(store: Store) -> None:
    def expect_raises(exc_type: type[BaseException], fn: Callable[[], Any]) -> None:
        try:
            fn()
        except exc_type:
            return
        raise AssertionError(f"expected {exc_type.__name__}")

    # put / get round trip, including non-ASCII text
    store.put("factories", {"id": "F-001", "name": "श्री मेटल वर्क्स", "cluster_id": "C-1"})
    got = store.get("factories", "F-001")
    assert got == {"id": "F-001", "name": "श्री मेटल वर्क्स", "cluster_id": "C-1"}, got
    assert store.get("factories", "F-404") is None

    # reads are copies
    got["name"] = "mutated"
    assert store.get("factories", "F-001")["name"] == "श्री मेटल वर्क्स"

    store.put("factories", {"id": "F-002", "name": "Sai Engg", "cluster_id": "C-2"})
    store.put("factories", {"id": "F-003", "name": "Om Bearings", "cluster_id": "C-1"})
    ids = [d["id"] for d in store.list("factories")]
    assert ids == ["F-001", "F-002", "F-003"], ids
    assert [d["id"] for d in store.query("factories", cluster_id="C-1")] == ["F-001", "F-003"]
    assert store.query("factories", cluster_id="C-9") == []

    # create-if-absent
    store.create("factories", {"id": "F-010", "name": "New", "cluster_id": "C-1"})
    expect_raises(DuplicateError, lambda: store.create("factories", {"id": "F-010", "name": "x"}))
    assert store.get("factories", "F-010")["name"] == "New"

    # delete
    assert store.delete("factories", "F-010") is True
    assert store.delete("factories", "F-010") is False

    # rejected inputs
    expect_raises(ValueError, lambda: store.get("nope", "F-001"))
    expect_raises(ValueError, lambda: store.put("nope", {"id": "X-1"}))
    expect_raises(ValueError, lambda: store.list("nope"))
    expect_raises(ValueError, lambda: store.query("nope", a=1))
    for bad_id in ["", "../x", "a/b", "-lead", "x" * 200, 5, None]:
        expect_raises(ValueError, lambda bad_id=bad_id: store.get("factories", bad_id))
    expect_raises(ValueError, lambda: store.put("factories", ["not", "a", "dict"]))
    expect_raises(ValueError, lambda: store.put("factories", {"name": "no id"}))
    expect_raises(ValueError, lambda: store.put("factories", {"id": "F-9", "v": {1, 2}}))
    expect_raises(ValueError, lambda: store.put("factories", {"id": "F-9", "v": float("nan")}))

    # transact: success commits and returns the value
    assert store.transact(lambda s: s.put("parts", {"id": "P-1", "canonical_name": "Bearing"})["id"]) == "P-1"
    assert store.get("parts", "P-1") is not None

    # transact: failure rolls back updates, inserts and deletes
    def failing(s: Store) -> None:
        s.put("factories", {"id": "F-001", "name": "changed", "cluster_id": "C-1"})
        s.put("factories", {"id": "F-900", "name": "ghost", "cluster_id": "C-1"})
        s.delete("factories", "F-002")
        raise RuntimeError("boom")

    try:
        store.transact(failing)
        raise AssertionError("transact should have re-raised")
    except RuntimeError:
        pass
    assert store.get("factories", "F-001")["name"] == "श्री मेटल वर्क्स"
    assert store.get("factories", "F-900") is None
    assert store.get("factories", "F-002") is not None

    # nested: inner failure undoes only inner writes, outer commit keeps its own
    def outer(s: Store) -> None:
        s.put("parts", {"id": "P-2", "canonical_name": "Belt"})
        try:
            s.transact(lambda t: (t.put("parts", {"id": "P-3", "canonical_name": "Valve"}),
                                  1 / 0))
        except ZeroDivisionError:
            pass

    store.transact(outer)
    assert store.get("parts", "P-2") is not None
    assert store.get("parts", "P-3") is None

    # re-entrant calls inside transact do not deadlock
    store.transact(lambda s: s.get("parts", "P-1") and s.list("parts"))

    # concurrent writers
    import threading as _th

    def writer(k: int) -> None:
        for i in range(25):
            store.put("audit", {"id": f"A-{k}-{i}", "n": i})

    threads = [_th.Thread(target=writer, args=(k,)) for k in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(store.list("audit")) == 100


if __name__ == "__main__":
    import shutil
    import sys
    import tempfile as _tf
    from pathlib import Path as _Path

    def check(cond: bool, msg: str) -> None:
        if not cond:
            print(f"FAIL: {msg}")
            sys.exit(1)

    tmp = _tf.mkdtemp(prefix="sparesetu-store-")
    try:
        # JsonStore: persistence across instances
        js = JsonStore(tmp)
        js.put("clusters", {"id": "C-PERSIST", "name": "MIDC Chakan Pune"})
        _self_check(js)
        leftovers = list(_Path(tmp).rglob("*.tmp"))
        check(not leftovers, f"temp files left behind: {leftovers}")
        reopened = JsonStore(tmp)
        check(reopened.get("clusters", "C-PERSIST") is not None, "document did not persist")
        check((_Path(tmp) / "factories" / "F-001.json").exists(), "expected one file per document")

        # InMemoryStore: same contract
        _self_check(InMemoryStore())

        # get_store(): env selection and singleton
        saved = {k: os.environ.get(k) for k in ("STORE_BACKEND", "SPARESETU_RUNTIME_DIR")}
        try:
            os.environ["STORE_BACKEND"] = "json"
            os.environ["SPARESETU_RUNTIME_DIR"] = str(_Path(tmp) / "env")
            reset_store()
            first = get_store()
            check(isinstance(first, JsonStore), "get_store should return JsonStore")
            check(get_store() is first, "get_store should be a singleton")
            os.environ["STORE_BACKEND"] = "bogus"
            reset_store()
            try:
                get_store()
                check(False, "unknown STORE_BACKEND should raise")
            except ValueError:
                pass
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            reset_store()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("store.py self-test OK")
