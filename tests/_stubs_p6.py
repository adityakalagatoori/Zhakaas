"""Throwaway stubs used by P6 to exercise api.py before the sibling modules exist.

`install()` registers a stub ONLY for a module whose file is missing, so once
P1..P10 land, the real modules are used untouched.
"""

from __future__ import annotations

import importlib.util
import math
import re
import sys
import types
import uuid
from datetime import datetime, timezone

PKG = "backend.src"


class IllegalTransition(Exception):
    pass


class MemoryStore:
    """Minimal in-memory store with the contract's get/put/list/query/transact."""

    def __init__(self) -> None:
        self.data: dict[str, dict[str, dict]] = {}

    def get(self, collection, record_id):
        return self.data.get(collection, {}).get(record_id)

    def put(self, collection, record_id, record):
        self.data.setdefault(collection, {})[record_id] = dict(record)
        return record

    def list(self, collection):
        return list(self.data.get(collection, {}).values())

    def query(self, collection, **filters):
        return [r for r in self.list(collection) if all(r.get(k) == v for k, v in filters.items())]

    def transact(self, fn):
        return fn(self)


def _stub_matcher():
    mod = types.ModuleType(f"{PKG}.matcher")

    def normalize(text):
        return re.sub(r"\s+", " ", text.strip().lower())

    def match_text(text, *args, **kwargs):
        if "bearing" in text.lower():
            return [{"part_id": "P-BRG-6205", "score": 0.92, "reasons": ["stub"]}]
        return []

    mod.normalize, mod.match_text = normalize, match_text
    return mod


def _stub_workflow():
    mod = types.ModuleType(f"{PKG}.workflow")
    mod.IllegalTransition = IllegalTransition

    def create_request(st, *, factory_id, part_query, qty_needed, urgency, idempotency_key):
        now = datetime.now(timezone.utc).isoformat()
        rec = {"id": f"R-{uuid.uuid4().hex[:8]}", "factory_id": factory_id, "part_query": part_query,
               "part_id": None, "qty_needed": qty_needed, "urgency": urgency, "status": "open",
               "created_at": now, "updated_at": now, "idempotency_key": idempotency_key,
               "hold_expires_at": None, "assigned_supplier_id": None,
               "history": [{"at": now, "from": None, "to": "open", "actor": "system", "note": ""}]}
        return st.put("requests", rec["id"], rec)

    def transition(st, request_id, *, to, actor, note=""):
        rec = st.get("requests", request_id)
        if rec["status"] == "closed" or (rec["status"] == "delivered" and to == "open"):
            raise IllegalTransition(f"{rec['status']} -> {to} is not allowed")
        rec = dict(rec, status=to)
        return st.put("requests", request_id, rec)

    def expire_holds(st, now=None):
        return 0

    mod.create_request, mod.transition, mod.expire_holds = create_request, transition, expire_holds
    return mod


def _stub_ranking():
    mod = types.ModuleType(f"{PKG}.ranking")

    def haversine_km(lat1, lng1, lat2, lng2):
        r = 6371.0088
        p1, p2 = math.radians(lat1), math.radians(lat2)
        dp, dl = p2 - p1, math.radians(lng2 - lng1)
        a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
        return 2 * r * math.asin(math.sqrt(a))

    mod.haversine_km = haversine_km
    return mod


def _stub_store():
    mod = types.ModuleType(f"{PKG}.store")
    _singleton = MemoryStore()
    mod.get_store = lambda: _singleton
    return mod


def _stub_ingest():
    mod = types.ModuleType(f"{PKG}.ingest")

    def ingest_stock_sheet(text, supplier_id, source):
        rows = [ln for ln in text.splitlines() if ln.strip()]
        return {"supplier_id": supplier_id, "source": source, "rows_total": len(rows), "rows_accepted": len(rows)}

    mod.ingest_stock_sheet = ingest_stock_sheet
    return mod


def _stub_security():
    mod = types.ModuleType(f"{PKG}.security")
    mod.MAX_BODY_BYTES = 64 * 1024

    def mask_phone(phone):
        digits = re.sub(r"\D", "", phone)
        return "*" * max(0, len(digits) - 2) + digits[-2:]

    def redact(text):
        return re.sub(r"\d{10}", "[REDACTED]", text)

    class RateLimiter:
        def __init__(self, max_requests=120, window_seconds=60):
            self.max, self.window, self.hits = max_requests, window_seconds, {}

        def allow(self, key):
            self.hits[key] = self.hits.get(key, 0) + 1
            return self.hits[key] <= self.max

    mod.mask_phone, mod.redact, mod.RateLimiter = mask_phone, redact, RateLimiter
    return mod


_FACTORIES = {
    "matcher": _stub_matcher, "workflow": _stub_workflow, "ranking": _stub_ranking,
    "store": _stub_store, "ingest": _stub_ingest, "security": _stub_security,
}


def install() -> None:
    """Register stubs for any sibling module whose file is not on disk yet."""
    for name, factory in _FACTORIES.items():
        full = f"{PKG}.{name}"
        if full in sys.modules:
            continue
        if importlib.util.find_spec(full) is None:
            sys.modules[full] = factory()
