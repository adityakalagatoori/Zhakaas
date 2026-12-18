"""Mutual-Aid Pool: factories in one cluster pledge spare parts they hold in excess and borrow
parts when they are in trouble.

Endpoints (router prefix /api/v1/features/pool):
    POST /pledge            factory pledges units of a part into the cluster pool
    POST /borrow            factory borrows units of a part from other factories' pledges
    POST /return            borrower returns every active loan of one borrow
    GET  /{cluster_id}      pool snapshot: availability per part, pledges, active loans

Business rules
    Fair use     A borrower may not borrow more units of a part than it has pledged of that
                 part in the last 30 days, minus the units it already has out on loan.
    Keep-one     A lender always keeps at least one unit of each part. The units it has
                 pledged in open (unexpired) pledges, plus the new pledge, must be at most
                 on_hand - 1.
    Availability A pledge can lend only while it is open (pledged_at <= now < expires_at,
                 30 days). Returning a borrow gives its units back to the pledge, so the
                 units are available to lend again.

Storage: two collections, pool_pledges and pool_loans. The shared store validates collection
names against store.COLLECTIONS, so register_collections() adds them at startup. store.py
should list them permanently (see the module-level POOL_COLLECTIONS).

Money and phone numbers are never accepted here. Quantities are small integers.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, TypeVar

from fastapi import APIRouter, Depends, Path
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import security
from .. import store as store_mod

POOL_WINDOW = timedelta(days=30)
KEEP_MIN_UNITS = 1
PLEDGE_COLLECTION = "pool_pledges"
LOAN_COLLECTION = "pool_loans"
POOL_COLLECTIONS = (PLEDGE_COLLECTION, LOAN_COLLECTION)

MAX_QTY = 100_000
MAX_ON_HAND = 1_000_000
_ID_PATTERN = r"^[A-Za-z]{1,3}-[A-Za-z0-9_-]{1,64}$"

T = TypeVar("T")


# ----- storage registration -----
def register_collections() -> None:
    """Add pool_pledges and pool_loans to the store's allowed collection names.

    store.COLLECTIONS is a frozenset, so this rebinds the module attribute to a larger set.
    An already-built in-memory store also gets empty buckets for the new names. Safe to call
    more than once. The permanent fix is to list both names in store.COLLECTIONS.
    """
    missing = [c for c in POOL_COLLECTIONS if c not in store_mod.COLLECTIONS]
    if not missing:
        return
    store_mod.COLLECTIONS = frozenset(set(store_mod.COLLECTIONS) | set(missing))
    inst = getattr(store_mod, "_STORE", None)
    data = getattr(inst, "_data", None)
    if isinstance(data, dict):
        for name in missing:
            data.setdefault(name, {})


def _store() -> store_mod.Store:
    register_collections()
    return store_mod.get_store()


# ----- errors -----
class PoolError(Exception):
    def __init__(self, status: int, code: str, message: str, fields: dict[str, Any] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.fields = fields or {}


def _error_response(exc: PoolError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={"error": {"code": exc.code, "message": exc.message, "fields": exc.fields}},
    )


# ----- time helpers -----
def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _is_open(pledge: dict, now: datetime) -> bool:
    return _parse(pledge["pledged_at"]) <= now < _parse(pledge["expires_at"])


def _available(pledge: dict) -> int:
    return int(pledge["qty"]) - int(pledge["lent_qty"])


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _require(st: store_mod.Store, collection: str, id_: str, label: str) -> dict:
    doc = st.get(collection, id_)
    if doc is None:
        raise PoolError(404, "NOT_FOUND", f"{label} {id_} not found", {"id": id_})
    return doc


# ----- request models -----
class PledgeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    factory_id: str = Field(pattern=_ID_PATTERN)
    part_id: str = Field(pattern=_ID_PATTERN)
    qty: int = Field(ge=1, le=MAX_QTY)
    on_hand: int = Field(ge=0, le=MAX_ON_HAND, description="units the factory holds now")

    @field_validator("factory_id", "part_id", "borrow_id", check_fields=False)
    @classmethod
    def _no_personal_id(cls, value: str) -> str:
        if security.contains_personal(value):
            raise ValueError("ids must be identifiers, not personal details")
        return value


class BorrowIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    factory_id: str = Field(pattern=_ID_PATTERN)
    part_id: str = Field(pattern=_ID_PATTERN)
    qty: int = Field(ge=1, le=MAX_QTY)

    @field_validator("factory_id", "part_id", "borrow_id", check_fields=False)
    @classmethod
    def _no_personal_id(cls, value: str) -> str:
        if security.contains_personal(value):
            raise ValueError("ids must be identifiers, not personal details")
        return value


class ReturnIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    factory_id: str = Field(pattern=_ID_PATTERN)
    borrow_id: str = Field(pattern=r"^BR-[A-Za-z0-9_-]{1,64}$")

    @field_validator("factory_id", "part_id", "borrow_id", check_fields=False)
    @classmethod
    def _no_personal_id(cls, value: str) -> str:
        if security.contains_personal(value):
            raise ValueError("ids must be identifiers, not personal details")
        return value


# ----- transaction bodies -----
def _pledge_tx(st: store_mod.Store, body: PledgeIn, now: datetime) -> dict:
    factory = _require(st, "factories", body.factory_id, "factory")
    _require(st, "parts", body.part_id, "part")
    cluster_id = factory["cluster_id"]

    committed = sum(
        int(p["qty"])
        for p in st.query(PLEDGE_COLLECTION, factory_id=body.factory_id, part_id=body.part_id)
        if _is_open(p, now)
    )
    ceiling = body.on_hand - KEEP_MIN_UNITS
    if committed + body.qty > ceiling:
        raise PoolError(
            409, "KEEP_ONE_RULE",
            "a lender must keep at least one unit of each part",
            {"on_hand": body.on_hand, "already_pledged": committed,
             "max_pledgeable": max(0, ceiling - committed)},
        )

    pledged_at = _iso(now)
    doc = {
        "id": _new_id("PL"),
        "cluster_id": cluster_id,
        "factory_id": body.factory_id,
        "part_id": body.part_id,
        "qty": body.qty,
        "lent_qty": 0,
        "on_hand_declared": body.on_hand,
        "pledged_at": pledged_at,
        "expires_at": _iso(now + POOL_WINDOW),
    }
    return st.put(PLEDGE_COLLECTION, security.scrub(doc))


def _borrow_tx(st: store_mod.Store, body: BorrowIn, now: datetime) -> dict:
    borrower = _require(st, "factories", body.factory_id, "factory")
    _require(st, "parts", body.part_id, "part")
    cluster_id = borrower["cluster_id"]

    # Fair use: cap = units pledged in the last 30 days minus units already on loan.
    window_start = now - POOL_WINDOW
    pledged_recent = sum(
        int(p["qty"])
        for p in st.query(PLEDGE_COLLECTION, factory_id=body.factory_id, part_id=body.part_id)
        if _parse(p["pledged_at"]) >= window_start
    )
    borrowed_active = sum(
        int(loan["qty"])
        for loan in st.query(LOAN_COLLECTION, borrower_id=body.factory_id,
                             part_id=body.part_id, status="active")
    )
    cap = max(0, pledged_recent - borrowed_active)
    if body.qty > cap:
        raise PoolError(
            409, "FAIR_USE_EXCEEDED",
            "cannot borrow more than the units pledged in the last 30 days",
            {"requested": body.qty, "borrow_cap": cap, "pledged_last_30_days": pledged_recent,
             "already_borrowed": borrowed_active},
        )

    # Availability: open pledges from other factories in the same cluster, oldest first.
    candidates = [
        p for p in st.query(PLEDGE_COLLECTION, cluster_id=cluster_id, part_id=body.part_id)
        if p["factory_id"] != body.factory_id and _is_open(p, now) and _available(p) > 0
    ]
    candidates.sort(key=lambda p: (p["pledged_at"], p["id"]))
    pool_total = sum(_available(p) for p in candidates)
    if pool_total < body.qty:
        raise PoolError(
            409, "POOL_INSUFFICIENT",
            "the cluster pool does not hold enough units of this part",
            {"requested": body.qty, "available": pool_total},
        )

    borrow_id = _new_id("BR")
    remaining = body.qty
    loans: list[dict] = []
    for pledge in candidates:
        if remaining <= 0:
            break
        take = min(remaining, _available(pledge))
        st.put(PLEDGE_COLLECTION, security.scrub({**pledge, "lent_qty": int(pledge["lent_qty"]) + take}))
        loan = {
            "id": _new_id("LN"),
            "borrow_id": borrow_id,
            "cluster_id": cluster_id,
            "part_id": body.part_id,
            "borrower_id": body.factory_id,
            "lender_id": pledge["factory_id"],
            "pledge_id": pledge["id"],
            "qty": take,
            "status": "active",
            "created_at": _iso(now),
            "returned_at": None,
        }
        loans.append(st.put(LOAN_COLLECTION, security.scrub(loan)))
        remaining -= take

    return {
        "borrow_id": borrow_id,
        "cluster_id": cluster_id,
        "borrower_id": body.factory_id,
        "part_id": body.part_id,
        "qty": body.qty,
        "status": "active",
        "loans": loans,
    }


def _return_tx(st: store_mod.Store, body: ReturnIn, now: datetime) -> dict:
    loans = st.query(LOAN_COLLECTION, borrow_id=body.borrow_id)
    if not loans:
        raise PoolError(404, "NOT_FOUND", f"borrow {body.borrow_id} not found", {"id": body.borrow_id})
    if any(loan["borrower_id"] != body.factory_id for loan in loans):
        raise PoolError(403, "NOT_BORROWER", "only the borrowing factory can return this borrow")
    active = [loan for loan in loans if loan["status"] == "active"]
    if not active:
        raise PoolError(409, "ALREADY_RETURNED", f"borrow {body.borrow_id} is already returned")

    returned: list[dict] = []
    for loan in active:
        pledge = st.get(PLEDGE_COLLECTION, loan["pledge_id"])
        if pledge is not None:
            new_lent = max(0, int(pledge["lent_qty"]) - int(loan["qty"]))
            st.put(PLEDGE_COLLECTION, security.scrub({**pledge, "lent_qty": new_lent}))
        returned.append(st.put(LOAN_COLLECTION, security.scrub({**loan, "status": "returned",
                                                  "returned_at": _iso(now)})))
    return {
        "borrow_id": body.borrow_id,
        "status": "returned",
        "returned_qty": sum(int(loan["qty"]) for loan in returned),
        "loans": returned,
    }


def _run(st: store_mod.Store, fn: Callable[[store_mod.Store], T]) -> T:
    return st.transact(fn)


# ----- snapshot -----
def pool_snapshot(st: store_mod.Store, cluster_id: str, now: datetime) -> dict:
    pledges = st.query(PLEDGE_COLLECTION, cluster_id=cluster_id)
    loans = st.query(LOAN_COLLECTION, cluster_id=cluster_id)
    active_loans = [loan for loan in loans if loan["status"] == "active"]

    parts: dict[str, dict[str, int]] = {}
    for pledge in pledges:
        if not _is_open(pledge, now):
            continue
        row = parts.setdefault(pledge["part_id"], {"pledged_open": 0, "lent_out": 0, "available": 0})
        row["pledged_open"] += int(pledge["qty"])
        row["lent_out"] += int(pledge["lent_qty"])
        row["available"] += _available(pledge)
    for loan in active_loans:
        parts.setdefault(loan["part_id"], {"pledged_open": 0, "lent_out": 0, "available": 0})

    return {
        "cluster_id": cluster_id,
        "as_of": _iso(now),
        "parts": [{"part_id": pid, **vals} for pid, vals in sorted(parts.items())],
        "pledges": [
            {**p, "available": _available(p), "open": _is_open(p, now)}
            for p in sorted(pledges, key=lambda p: (p["pledged_at"], p["id"]))
        ],
        "active_loans": active_loans,
    }


# ----- routes -----
router = APIRouter(prefix="/api/v1/features/pool")


@router.post("/pledge", status_code=201)
def pledge(body: PledgeIn, st: store_mod.Store = Depends(_store)):
    try:
        return _run(st, lambda tx: _pledge_tx(tx, body, _now()))
    except PoolError as exc:
        return _error_response(exc)


@router.post("/borrow", status_code=201)
def borrow(body: BorrowIn, st: store_mod.Store = Depends(_store)):
    try:
        return _run(st, lambda tx: _borrow_tx(tx, body, _now()))
    except PoolError as exc:
        return _error_response(exc)


@router.post("/return")
def return_loans(body: ReturnIn, st: store_mod.Store = Depends(_store)):
    try:
        return _run(st, lambda tx: _return_tx(tx, body, _now()))
    except PoolError as exc:
        return _error_response(exc)


@router.get("/{cluster_id}")
def get_pool(cluster_id: str = Path(pattern=_ID_PATTERN), st: store_mod.Store = Depends(_store)):
    if security.contains_personal(cluster_id):
        return _error_response(PoolError(400, "INVALID_ID", "cluster id must be an identifier"))
    if st.get("clusters", cluster_id) is None:
        return _error_response(PoolError(404, "NOT_FOUND", f"cluster {cluster_id} not found"))
    return pool_snapshot(st, cluster_id, _now())
