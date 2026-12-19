"""Vercel entry point for the SpareSetu API.

Vercel runs this file as a Python serverless function and routes /api/* to it.
The FastAPI app lives in backend/src/api.py and imports as `src.api`, so the
backend folder is put on the path first.

Storage is chosen at start-up:
  - REDIS_URL or KV_URL set: RedisStore (backend/src/redis_store.py). State is shared by
    every serverless instance and survives cold starts.
  - otherwise: the JSON store under /tmp. Each instance has its own copy, and runtime
    writes last only as long as the warm instance.

On a start with an empty store, the synthetic catalogue, suppliers, factories and stock
are loaded so the demo has data. The load runs in one transaction that checks emptiness
first, so two cold instances cannot both load it.
"""

import json
import logging
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
os.environ.setdefault("STORE_BACKEND", "json")
os.environ.setdefault("SPARESETU_RUNTIME_DIR", "/tmp/sparesetu")

from src.api import app  # noqa: E402  (imported after the path setup above)
from src.store import Store, get_store  # noqa: E402

_log = logging.getLogger("sparesetu.vercel")
_SYNTH = ROOT / "data" / "synthetic"


def _rows(path: Path) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict):
        data = data.get("items", [])
    return [row for row in data if isinstance(row, dict) and "id" in row]


def _choose_store() -> Store:
    """RedisStore when a Redis URL is configured, otherwise the JSON store under /tmp."""
    if os.environ.get("REDIS_URL") or os.environ.get("KV_URL"):
        from src.redis_store import open_redis_store

        return open_redis_store()
    return get_store()


def _seed(store: Store) -> None:
    """Load the demo data, but only into an empty store. Runs inside one transaction."""
    if store.list("clusters"):
        return
    world = json.loads((_SYNTH / "world.json").read_text(encoding="utf-8"))
    for name in ("clusters", "parts", "suppliers", "factories"):
        for row in world.get(name, []):
            if isinstance(row, dict) and "id" in row:
                store.put(name, row)
    matches = json.loads((_SYNTH / "stock_matches.json").read_text(encoding="utf-8"))
    for row in _rows(_SYNTH / "stock.json"):
        if row["id"] in matches:
            row["part_id"] = matches[row["id"]]
        store.put("stock", row)


def _bootstrap(store: Store) -> None:
    store.transact(_seed)
    _log.info("demo data ready (%s)", type(store).__name__)


try:
    app.state.store = _choose_store()
    _bootstrap(app.state.store)
except Exception:  # the API still starts; the pages show empty lists
    _log.exception("store setup or demo data bootstrap failed")
