"""SpareSetu request state machine (contract section 3). Owner: P4.

Every public function takes an explicit `now` so tests are deterministic.
Every mutation runs inside `store.transact(...)`, so it is atomic.
Only the store interface is used: get, put, list, transact.
"""

from __future__ import annotations

import copy
import hashlib
from datetime import datetime, timedelta, timezone
from functools import partial
from typing import Any, Dict, List, Optional, Set

try:  # shared definitions from P1 when available
    from backend.src.models import IllegalTransition  # type: ignore
    from backend.src.models import TRANSITIONS as _MODEL_TRANSITIONS  # type: ignore
except ImportError:  # fallback if models.py is missing these names

    class IllegalTransition(Exception):
        """A transition the state machine does not allow."""

    _MODEL_TRANSITIONS = None


class InvalidInput(ValueError):
    """Bad argument to a workflow function."""


class NotFound(LookupError):
    """Referenced request, factory or idempotency record does not exist."""


# --- constants -------------------------------------------------------------

OPEN = "open"
MATCHED = "matched"
HELD = "held"
ACCEPTED = "accepted"
DISPATCHED = "dispatched"
DISPATCH_FAILED = "dispatch_failed"
DELIVERED = "delivered"
CLOSED = "closed"
NO_MATCH = "no_match"
CANCELLED = "cancelled"

ALL_STATES: Set[str] = {
    OPEN, MATCHED, HELD, ACCEPTED, DISPATCHED, DISPATCH_FAILED,
    DELIVERED, CLOSED, NO_MATCH, CANCELLED,
}

URGENCIES: Set[str] = {"line_down", "critical", "planned"}

# Legal edges, taken from models.TRANSITIONS when P1 provides it (same contract, section 3).
# Anything not listed raises IllegalTransition.
_FALLBACK_TRANSITIONS: Dict[str, Set[str]] = {
    OPEN: {MATCHED, NO_MATCH, CANCELLED},
    MATCHED: {HELD, NO_MATCH, CANCELLED},
    HELD: {ACCEPTED, MATCHED, CANCELLED},          # HELD -> MATCHED is the expiry edge
    ACCEPTED: {DISPATCHED, DISPATCH_FAILED, CANCELLED},
    DISPATCHED: {DELIVERED, DISPATCH_FAILED, CANCELLED},  # EC-071: supplier fails after dispatch
    DISPATCH_FAILED: {MATCHED, CANCELLED},         # failed supplier excluded
    DELIVERED: {CLOSED},                           # cancel is not allowed once delivered
    NO_MATCH: {OPEN, CANCELLED},                   # OPEN again when new stock appears
    CLOSED: set(),
    CANCELLED: set(),
}
ALLOWED_TRANSITIONS: Dict[str, Set[str]] = (
    {k: set(v) for k, v in _MODEL_TRANSITIONS.items()}
    if _MODEL_TRANSITIONS is not None
    else _FALLBACK_TRANSITIONS
)

# Offer states that count as "a supplier is on the hook for this request".
_HOLDABLE_OFFER_STATES = ("held",)

HOLD_WINDOW = timedelta(minutes=30)
MAX_QTY = 100_000
MAX_TEXT = 200

_UTC = timezone.utc


# --- helpers ---------------------------------------------------------------

def _as_utc(now: Any) -> datetime:
    """Return `now` as an aware UTC datetime. Naive datetimes are taken as UTC."""
    if not isinstance(now, datetime):
        raise InvalidInput("now must be a datetime")
    if now.tzinfo is None:
        return now.replace(tzinfo=_UTC)
    return now.astimezone(_UTC)


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="microseconds").replace("+00:00", "Z")


def _parse_ts(value: Optional[str]) -> Optional[datetime]:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return _as_utc(value)
    text = str(value)
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        return _as_utc(datetime.fromisoformat(text))
    except ValueError as exc:
        raise InvalidInput(f"bad timestamp: {value!r}") from exc


def _text(value: Any, field: str, max_len: int = MAX_TEXT) -> str:
    if not isinstance(value, str):
        raise InvalidInput(f"{field} must be a string")
    cleaned = value.strip()
    if not cleaned:
        raise InvalidInput(f"{field} must not be empty")
    if len(cleaned) > max_len:
        raise InvalidInput(f"{field} must be at most {max_len} characters")
    return cleaned


def _request_id(factory_id: str, key: str) -> str:
    digest = hashlib.sha256(f"{factory_id}\x1f{key}".encode("utf-8")).hexdigest()
    return "R-" + digest[:16]


def _idempotency_id(factory_id: str, key: str) -> str:
    # Scoped per factory so one factory's key cannot collide with another's.
    import hashlib

    digest = hashlib.sha256(f"{factory_id}|{key}".encode("utf-8")).hexdigest()
    return f"IK-{digest[:40]}"


def _load(store, request_id: str) -> Dict[str, Any]:
    doc = store.get("requests", request_id)
    if doc is None:
        raise NotFound(f"request {request_id} not found")
    return copy.deepcopy(doc)


def _check_legal(req: Dict[str, Any], to: str) -> None:
    current = req.get("status")
    if to not in ALLOWED_TRANSITIONS.get(current, set()):
        raise IllegalTransition(f"cannot move request from {current!r} to {to!r}")


def _pick_offer_to_hold(store, req: Dict[str, Any]):
    """Return (offer, is_new_hold). Prefers an existing held offer, else the best open offer.

    Suppliers in `excluded_supplier_ids` are never offered a hold.
    """
    rid = req["id"]
    excluded = set(req.get("excluded_supplier_ids") or [])
    offers = [o for o in store.list("offers", request_id=rid) if o.get("supplier_id") not in excluded]
    for offer in offers:
        if offer.get("state") in _HOLDABLE_OFFER_STATES:
            return offer, False
    open_offers = [o for o in offers if o.get("state") == "offered"]
    if not open_offers:
        raise IllegalTransition(f"request {rid} has no eligible offer to hold")
    open_offers.sort(key=lambda o: (-(o.get("score") or 0.0), str(o.get("id"))))
    return open_offers[0], True


def _move(req: Dict[str, Any], to: str, actor: str, note: str, at: datetime) -> None:
    """Validate and apply one transition in place. Caller persists the doc."""
    _check_legal(req, to)
    current = req.get("status")
    stamp = _iso(at)
    req.setdefault("history", []).append(
        {"at": stamp, "from": current, "to": to, "actor": actor, "note": note}
    )
    req["status"] = to
    req["updated_at"] = stamp
    if to == HELD:
        req["hold_expires_at"] = _iso(at + HOLD_WINDOW)
    elif current == HELD:
        req["hold_expires_at"] = None


def _exclude(req: Dict[str, Any], supplier_ids: Set[str]) -> None:
    current = set(req.get("excluded_supplier_ids") or [])
    current.update(s for s in supplier_ids if s)
    req["excluded_supplier_ids"] = sorted(current)


def _actor(value: Any) -> str:
    return _text(value, "actor", max_len=100)


def _note(value: Any) -> str:
    if value is None:
        return ""
    return str(value)[:500]


# --- public API ------------------------------------------------------------

def create_request(
    store,
    factory_id: str,
    part_query: str,
    qty_needed: int,
    urgency: str,
    idempotency_key: str,
    now: datetime,
) -> Dict[str, Any]:
    """Create an OPEN request. Same (factory_id, idempotency_key) returns the original."""
    at = _as_utc(now)
    factory_id = _text(factory_id, "factory_id", max_len=64)
    key = _text(idempotency_key, "idempotency_key", max_len=128)
    query = _text(part_query, "part_query")
    if isinstance(qty_needed, bool) or not isinstance(qty_needed, int):
        raise InvalidInput("qty_needed must be an integer")
    if not 1 <= qty_needed <= MAX_QTY:
        raise InvalidInput(f"qty_needed must be between 1 and {MAX_QTY}")
    if urgency not in URGENCIES:
        raise InvalidInput(f"urgency must be one of {sorted(URGENCIES)}")

    def op() -> Dict[str, Any]:
        idem_id = _idempotency_id(factory_id, key)
        record = store.get("idempotency", idem_id)
        if record is not None:
            existing = store.get("requests", record["request_id"])
            if existing is None:
                raise NotFound(f"request {record['request_id']} missing for idempotency key")
            return copy.deepcopy(existing)

        if store.get("factories", factory_id) is None:
            raise NotFound(f"factory {factory_id} not found")

        rid = _request_id(factory_id, key)
        stamp = _iso(at)
        req = {
            "id": rid,
            "factory_id": factory_id,
            "part_query": query,
            "part_id": None,
            "qty_needed": qty_needed,
            "urgency": urgency,
            "status": OPEN,
            "created_at": stamp,
            "updated_at": stamp,
            "idempotency_key": key,
            "hold_expires_at": None,
            "assigned_supplier_id": None,
            "excluded_supplier_ids": [],
            "history": [
                {"at": stamp, "from": None, "to": OPEN,
                 "actor": f"factory:{factory_id}", "note": "request created"}
            ],
        }
        store.put("requests", rid, req)
        store.put("idempotency", idem_id,
                  {"id": idem_id, "request_id": rid, "created_at": stamp})
        return copy.deepcopy(req)

    return store.transact(op)


def transition(
    store,
    request_id: str,
    to: str,
    actor: str,
    note: str,
    now: datetime,
) -> Dict[str, Any]:
    """Apply one legal transition and append to history. Raises IllegalTransition."""
    at = _as_utc(now)
    if to not in ALL_STATES:
        raise InvalidInput(f"unknown state {to!r}")
    actor_val = _actor(actor)
    note_val = _note(note)

    def op() -> Dict[str, Any]:
        req = _load(store, request_id)
        _check_legal(req, to)
        if to == HELD:
            # A hold needs a supplier: reserve the best eligible offer.
            offer, _is_new = _pick_offer_to_hold(store, req)
            offer = copy.deepcopy(offer)
            offer["state"] = "held"
            store.put("offers", offer["id"], offer)
            req["assigned_supplier_id"] = offer.get("supplier_id")
        elif to == ACCEPTED:
            for offer in store.list("offers", request_id=request_id):
                if offer.get("state") == "held":
                    offer = copy.deepcopy(offer)
                    offer["state"] = "accepted"
                    store.put("offers", offer["id"], offer)
        _move(req, to, actor_val, note_val, at)
        store.put("requests", request_id, req)
        return copy.deepcopy(req)

    return store.transact(op)


def expire_holds(store, now: datetime) -> List[str]:
    """Move HELD requests whose hold has expired (now >= hold_expires_at) back to MATCHED.

    The supplier on the held offer is excluded and its offer is marked `expired`.
    Returns the ids of requests that were expired in this call.
    """
    at = _as_utc(now)
    candidates = [r["id"] for r in store.list("requests", status=HELD)]
    expired: List[str] = []
    for rid in candidates:
        if store.transact(partial(_expire_one, store, rid, at)):
            expired.append(rid)
    return expired


def _expire_one(store, rid: str, at: datetime) -> bool:
    req = _load(store, rid)  # re-read inside the transaction
    if req.get("status") != HELD:
        return False
    deadline = _parse_ts(req.get("hold_expires_at"))
    if deadline is None or at < deadline:
        return False

    suppliers: Set[str] = set()
    for offer in store.list("offers", request_id=rid):
        if offer.get("state") == "held":
            offer = copy.deepcopy(offer)
            offer["state"] = "expired"
            store.put("offers", offer["id"], offer)
            suppliers.add(offer.get("supplier_id"))
    if req.get("assigned_supplier_id"):
        suppliers.add(req["assigned_supplier_id"])

    _exclude(req, suppliers)
    req["assigned_supplier_id"] = None
    _move(req, MATCHED, "system", "hold expired; supplier excluded", at)
    store.put("requests", rid, req)
    return True


def reassign_on_dispatch_failure(store, request_id: str, now: datetime) -> Dict[str, Any]:
    """DISPATCH_FAILED -> MATCHED, excluding the supplier that failed.

    Accepted offers on the request are marked `rejected`. Raises IllegalTransition
    unless the request is currently DISPATCH_FAILED.
    """
    at = _as_utc(now)

    def op() -> Dict[str, Any]:
        req = _load(store, request_id)
        if req.get("status") != DISPATCH_FAILED:
            raise IllegalTransition(
                f"reassign needs status {DISPATCH_FAILED!r}, got {req.get('status')!r}"
            )
        failed: Set[str] = set()
        for offer in store.list("offers", request_id=request_id):
            if offer.get("state") == "accepted":
                offer = copy.deepcopy(offer)
                offer["state"] = "rejected"
                store.put("offers", offer["id"], offer)
                failed.add(offer.get("supplier_id"))
        if req.get("assigned_supplier_id"):
            failed.add(req["assigned_supplier_id"])

        _exclude(req, failed)
        req["assigned_supplier_id"] = None
        _move(req, MATCHED, "system", "dispatch failed; supplier excluded, reassigning", at)
        store.put("requests", request_id, req)
        return copy.deepcopy(req)

    return store.transact(op)


def reopen_on_new_stock(store, request_id: str, now: datetime) -> Dict[str, Any]:
    """NO_MATCH -> OPEN when new stock appears. Excluded suppliers are kept.

    Raises IllegalTransition unless the request is currently NO_MATCH.
    """
    at = _as_utc(now)

    def op() -> Dict[str, Any]:
        req = _load(store, request_id)
        _move(req, OPEN, "system", "new stock appeared", at)
        store.put("requests", request_id, req)
        return copy.deepcopy(req)

    return store.transact(op)


def allowed_next(status: str) -> List[str]:
    """Sorted list of states reachable from `status` (for API hints and UI)."""
    return sorted(ALLOWED_TRANSITIONS.get(status, set()))


__all__ = [
    "ALL_STATES", "ALLOWED_TRANSITIONS", "HOLD_WINDOW", "URGENCIES",
    "IllegalTransition", "InvalidInput", "NotFound",
    "create_request", "transition", "expire_holds",
    "reassign_on_dispatch_failure", "reopen_on_new_stock", "allowed_next",
]
