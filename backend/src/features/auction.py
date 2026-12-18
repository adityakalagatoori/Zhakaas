"""SpareSetu feature: Fast Reverse Auction for line-down requests.

When a factory posts a line-down request, nearby suppliers may bid a price and an
ETA inside a short window. At close, bids are scored and the best one is held
through ``workflow.transition``.

Rules
-----
* The first bid opens the window: ``closes_at = opened_at + window_minutes``
  (default 20). Every call takes an explicit ``now`` so tests are deterministic.
* A bid at or after ``closes_at`` is rejected. Bids are never accepted late.
* Scoring (higher is better), computed across the bids of one auction:
    - ETA       60 percent: ``min_eta / eta`` (1.0 for the fastest bid)
    - price     25 percent: ``min_price / price`` (1.0 for the cheapest bid)
    - reliability 15 percent: supplier ``reliability_score`` in [0, 1]
  The ETA weight is read from ``ranking.URGENCY_WEIGHTS["line_down"]``. The
  other two are the spec values. The ranking module is only read, never edited.
* Ties are broken by: lower ETA, then lower price, then earlier bid time, then
  supplier id. The result never depends on the order bids arrived in the store.
* Closing before the window ends is refused (409). Closing with no bids leaves
  the request exactly as it was (still open). Closing after an award is
  idempotent and returns the stored award.
* Winner is held via ``workflow.transition(..., HELD)``. The whole close runs in
  one ``store.transact``, so any failure rolls back every write.

Storage (only the existing collections; no schema changes)
----------------------------------------------------------
* ``offers``: one doc per bid, id ``OFA-<sha256 prefix>``, ``source="auction"``,
  ``state="offered"``. Losing bids become ``rejected`` at award time.
* ``audit``: one window doc per request, id ``AUC-<request_id>``, holding
  ``opened_at``, ``closes_at``, status ``open`` or ``awarded``, and the award.
"""

from __future__ import annotations

import hashlib
import math
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import ranking, security, workflow
from ..store import get_store

__all__ = [
    "router",
    "AuctionError",
    "BidWindowClosed",
    "WindowStillOpen",
    "submit_bid",
    "close_auction",
    "score_bids",
    "DEFAULT_WINDOW_MINUTES",
]

DEFAULT_WINDOW_MINUTES = 20
MIN_WINDOW_MINUTES = 1
MAX_WINDOW_MINUTES = 120
MAX_PRICE_INR = 10_000_000.0
MAX_ETA_HOURS = 14 * 24.0

W_ETA: float = ranking.URGENCY_WEIGHTS["line_down"][0]  # 0.60, shared with ranking
W_PRICE: float = 0.25
W_RELIABILITY: float = 0.15
assert abs(W_ETA + W_PRICE + W_RELIABILITY - 1.0) < 1e-9

_EPS = 1e-6
_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
_UTC = timezone.utc
_AUCTION_SOURCE = "auction"
_OFFERED = "offered"
_REJECTED = "rejected"
_BIDDABLE = (workflow.OPEN, workflow.MATCHED)


# --------------------------------------------------------------------------- #
# Errors
# --------------------------------------------------------------------------- #
class AuctionError(Exception):
    """Base error. ``status`` is the HTTP status, ``code`` the stable error code."""

    status = 400
    code = "auction_error"

    def __init__(self, message: str, code: Optional[str] = None, status: Optional[int] = None):
        super().__init__(message)
        self.message = message
        if code is not None:
            self.code = code
        if status is not None:
            self.status = status


class InvalidBid(AuctionError):
    status = 422
    code = "invalid_bid"


class RequestNotFound(AuctionError):
    status = 404
    code = "request_not_found"


class SupplierNotFound(AuctionError):
    status = 404
    code = "supplier_not_found"


class BidNotAllowed(AuctionError):
    status = 409
    code = "request_not_open"


class SupplierExcluded(AuctionError):
    status = 409
    code = "supplier_excluded"


class OutOfRange(AuctionError):
    status = 422
    code = "supplier_out_of_range"


class BidWindowClosed(AuctionError):
    status = 409
    code = "bid_window_closed"


class WindowStillOpen(AuctionError):
    status = 409
    code = "window_open"


class AuctionConflict(AuctionError):
    status = 409
    code = "hold_conflict"


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _as_utc(now: Any) -> datetime:
    if not isinstance(now, datetime):
        raise InvalidBid("now must be a datetime", code="invalid_time", status=400)
    if now.tzinfo is None:
        return now.replace(tzinfo=_UTC)
    return now.astimezone(_UTC)


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="microseconds").replace("+00:00", "Z")


def _parse(value: str) -> datetime:
    text = value[:-1] + "+00:00" if value.endswith("Z") else value
    return _as_utc(datetime.fromisoformat(text))


def _check_request_id(request_id: Any) -> str:
    if not isinstance(request_id, str) or not _ID_RE.fullmatch(request_id):
        raise RequestNotFound(f"invalid request id: {request_id!r}", status=400, code="invalid_request_id")
    return request_id


def _clamp01(value: float) -> float:
    if math.isnan(value):
        return 0.0
    return max(0.0, min(1.0, value))


def _finite(value: Any, field: str) -> float:
    if value is None or isinstance(value, bool):
        raise InvalidBid(f"{field} must be a number", code="invalid_bid")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise InvalidBid(f"{field} must be a number", code="invalid_bid") from exc
    if math.isnan(number) or math.isinf(number):
        raise InvalidBid(f"{field} must be finite", code="invalid_bid")
    return number


def _bid_id(request_id: str, supplier_id: str) -> str:
    digest = hashlib.sha256(f"{request_id}\x1f{supplier_id}".encode("utf-8")).hexdigest()
    return "OFA-" + digest[:32]


def _window_id(request_id: str) -> str:
    return f"AUC-{request_id}"


def _ratio(best: float, value: float) -> float:
    """1.0 for the best (lowest) value, falling towards 0 for worse values."""
    if value <= best:
        return 1.0
    return _clamp01(max(best, _EPS) / max(value, _EPS))


def _sort_key(bid: Dict[str, Any]) -> tuple:
    return (-bid["score"], bid["eta_hours"], bid["price_inr"], bid["submitted_at"], bid["supplier_id"])


# --------------------------------------------------------------------------- #
# Scoring (pure)
# --------------------------------------------------------------------------- #
def score_bids(bids: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Score a set of bids and return them best first.

    Each input dict needs ``supplier_id``, ``price_inr``, ``eta_hours``,
    ``submitted_at``, and optionally ``reliability_score``. Inputs are not mutated.
    Scores are relative to the bids in this auction, so the result is
    independent of input order.
    """
    if not bids:
        return []
    min_eta = min(float(b["eta_hours"]) for b in bids)
    min_price = min(float(b["price_inr"]) for b in bids)

    scored: List[Dict[str, Any]] = []
    for bid in bids:
        eta = float(bid["eta_hours"])
        price = float(bid["price_inr"])
        rel_raw = bid.get("reliability_score")
        rel = ranking.DEFAULT_RELIABILITY if rel_raw is None else _clamp01(float(rel_raw))
        eta_score = _ratio(min_eta, eta)
        price_score = _ratio(min_price, price)
        score = round(W_ETA * eta_score + W_PRICE * price_score + W_RELIABILITY * rel, 6)
        row = dict(bid)
        row.update({
            "score": _clamp01(score),
            "eta_score": round(eta_score, 6),
            "price_score": round(price_score, 6),
            "reliability_component": round(rel, 6),
        })
        scored.append(row)
    scored.sort(key=_sort_key)
    for rank, row in enumerate(scored, start=1):
        row["rank"] = rank
    return scored


def _bid_view(doc: Dict[str, Any]) -> Dict[str, Any]:
    keys = ("supplier_id", "price_inr", "eta_hours", "distance_km", "score", "rank",
            "state", "submitted_at", "reliability_score", "verified", "kind", "eta_score",
            "price_score", "reliability_component")
    return {k: doc.get(k) for k in keys if k in doc}


def _window_view(window: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if window is None:
        return None
    return {k: window.get(k) for k in ("opened_at", "closes_at", "window_minutes", "status",
                                       "winner_supplier_id", "awarded_at")}


# --------------------------------------------------------------------------- #
# Public API (every function takes an explicit ``now``)
# --------------------------------------------------------------------------- #
def submit_bid(
    store,
    request_id: str,
    supplier_id: str,
    price_inr: Any,
    eta_hours: Any,
    now: datetime,
    window_minutes: Optional[int] = None,
) -> Dict[str, Any]:
    """Place or replace a supplier's bid. The first bid opens the window.

    Re-bidding by the same supplier replaces the earlier bid while the window is open.
    Raises AuctionError subclasses; nothing is written when one is raised.
    """
    at = _as_utc(now)
    _check_request_id(request_id)
    if not isinstance(supplier_id, str) or not _ID_RE.fullmatch(supplier_id or ""):
        raise InvalidBid("supplier_id is required", code="invalid_bid")
    price = _finite(price_inr, "price_inr")
    eta = _finite(eta_hours, "eta_hours")
    if price <= 0 or price > MAX_PRICE_INR:
        raise InvalidBid(f"price_inr must be > 0 and <= {MAX_PRICE_INR:g}", code="invalid_bid")
    if eta < 0 or eta > MAX_ETA_HOURS:
        raise InvalidBid(f"eta_hours must be between 0 and {MAX_ETA_HOURS:g}", code="invalid_bid")
    if window_minutes is None:
        minutes = DEFAULT_WINDOW_MINUTES
    else:
        if isinstance(window_minutes, bool) or not isinstance(window_minutes, int):
            raise InvalidBid("window_minutes must be an integer", code="invalid_bid")
        if not MIN_WINDOW_MINUTES <= window_minutes <= MAX_WINDOW_MINUTES:
            raise InvalidBid(
                f"window_minutes must be between {MIN_WINDOW_MINUTES} and {MAX_WINDOW_MINUTES}",
                code="invalid_bid",
            )
        minutes = window_minutes

    def op() -> Dict[str, Any]:
        req = store.get("requests", request_id)
        if req is None:
            raise RequestNotFound(f"request {request_id} not found")
        if req.get("status") not in _BIDDABLE:
            raise BidNotAllowed(f"request is {req.get('status')}; bids are closed for it")
        if supplier_id in (req.get("excluded_supplier_ids") or []):
            raise SupplierExcluded(f"supplier {supplier_id} is excluded from this request")

        supplier = store.get("suppliers", supplier_id)
        if supplier is None:
            raise SupplierNotFound(f"supplier {supplier_id} not found")
        factory = store.get("factories", req.get("factory_id")) or {}
        distance = ranking.haversine_km(factory.get("lat"), factory.get("lng"),
                                        supplier.get("lat"), supplier.get("lng"))
        if math.isinf(distance) or distance > ranking.DEFAULT_MAX_RADIUS_KM:
            raise OutOfRange(
                f"supplier {supplier_id} is outside the {ranking.DEFAULT_MAX_RADIUS_KM:g} km radius"
            )

        wid = _window_id(request_id)
        window = store.get("audit", wid)
        if window is None:
            closes_at = at + timedelta(minutes=minutes)
            window = {
                "id": wid,
                "kind": "auction_window",
                "request_id": request_id,
                "opened_at": _iso(at),
                "closes_at": _iso(closes_at),
                "window_minutes": minutes,
                "status": "open",
                "winner_supplier_id": None,
                "awarded_at": None,
            }
            store.put("audit", wid, security.scrub(window))
        else:
            if window.get("status") != "open":
                raise BidNotAllowed("this auction has already been awarded")
            if at >= _parse(window["closes_at"]):
                raise BidWindowClosed(f"bid window closed at {window['closes_at']}")

        reliability = supplier.get("reliability_score")
        bid = {
            "id": _bid_id(request_id, supplier_id),
            "request_id": request_id,
            "supplier_id": supplier_id,
            "stock_item_id": None,
            "qty": req.get("qty_needed"),
            "price_inr": price,
            "eta_hours": round(eta, 4),
            "distance_km": round(distance, 2),
            "score": None,
            "state": _OFFERED,
            "source": _AUCTION_SOURCE,
            "kind": supplier.get("kind"),
            "verified": bool(supplier.get("verified")),
            "reliability_score": reliability,
            "submitted_at": _iso(at),
        }
        store.put("offers", bid["id"], security.scrub(bid))
        return {"bid": _bid_view(bid), "window": _window_view(window)}

    return store.transact(op)


def close_auction(store, request_id: str, now: datetime) -> Dict[str, Any]:
    """Close the auction, award the best bid, and hold it. Returns a result dict.

    Result ``status`` is one of:
      * ``no_bids``: nothing was bid; the request is left untouched.
      * ``awarded``: the winner is held. Repeat calls return the same award.
    Raises WindowStillOpen while the window has not ended.
    """
    at = _as_utc(now)
    _check_request_id(request_id)

    def op() -> Dict[str, Any]:
        req = store.get("requests", request_id)
        if req is None:
            raise RequestNotFound(f"request {request_id} not found")

        wid = _window_id(request_id)
        window = store.get("audit", wid)
        if window is None:
            return {"request_id": request_id, "status": "no_bids", "winner": None,
                    "request_status": req.get("status"), "bids": [], "window": None}

        if window.get("status") == "awarded":
            winner_id = window.get("winner_supplier_id")
            held = store.get("requests", request_id) or req
            return {"request_id": request_id, "status": "awarded", "winner": winner_id,
                    "request_status": held.get("status"),
                    "bids": _ranked_views(store, request_id), "window": _window_view(window)}

        if at < _parse(window["closes_at"]):
            raise WindowStillOpen(f"window is open until {window['closes_at']}")

        bids = [
            b for b in store.list("offers", request_id=request_id)
            if b.get("source") == _AUCTION_SOURCE and b.get("state") == _OFFERED
        ]
        bids = [b for b in bids if _parse(b["submitted_at"]) < _parse(window["closes_at"])]
        if not bids:
            return {"request_id": request_id, "status": "no_bids", "winner": None,
                    "request_status": req.get("status"), "bids": [], "window": _window_view(window)}

        if req.get("status") not in _BIDDABLE:
            raise AuctionConflict(f"request is {req.get('status')}; cannot award")

        ranked = score_bids(bids)
        winner = ranked[0]
        winner_id = winner["supplier_id"]

        # Persist scores; losing auction bids and any other open offers are superseded.
        for row in ranked:
            doc = store.get("offers", row["id"])
            if doc is None:
                continue
            doc["score"] = row["score"]
            doc["rank"] = row["rank"]
            if row["supplier_id"] != winner_id:
                doc["state"] = _REJECTED
                doc["rejected_reason"] = "outbid in auction"
            store.put("offers", doc["id"], security.scrub(doc))
        for other in store.list("offers", request_id=request_id):
            if other.get("source") != _AUCTION_SOURCE and other.get("state") == _OFFERED:
                other = dict(other)
                other["state"] = _REJECTED
                other["rejected_reason"] = "superseded by auction"
                store.put("offers", other["id"], security.scrub(other))

        if req.get("status") == workflow.OPEN:
            workflow.transition(store, request_id, workflow.MATCHED, "auction",
                                "auction closed; bids received", at)
        try:
            held_req = workflow.transition(store, request_id, workflow.HELD, "auction",
                                           f"auction winner {winner_id}", at)
        except workflow.IllegalTransition as exc:
            raise AuctionConflict(f"cannot hold winner {winner_id}: {exc}") from exc
        if held_req.get("assigned_supplier_id") != winner_id:
            raise AuctionConflict(
                f"hold went to {held_req.get('assigned_supplier_id')} instead of {winner_id}"
            )

        window = dict(window)
        window.update({"status": "awarded", "winner_supplier_id": winner_id, "awarded_at": _iso(at)})
        store.put("audit", wid, security.scrub(window))
        return {"request_id": request_id, "status": "awarded", "winner": winner_id,
                "request_status": held_req.get("status"),
                "bids": [_bid_view(r) for r in ranked], "window": _window_view(window)}

    return store.transact(op)


def _ranked_views(store, request_id: str) -> List[Dict[str, Any]]:
    bids = [b for b in store.list("offers", request_id=request_id)
            if b.get("source") == _AUCTION_SOURCE]
    return [_bid_view(b) for b in sorted(bids, key=lambda b: (b.get("score") is None, -(b.get("score") or 0.0), b["supplier_id"]))]


# --------------------------------------------------------------------------- #
# HTTP
# --------------------------------------------------------------------------- #
router = APIRouter(prefix="/api/v1/features/auction")


class BidIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    supplier_id: str = Field(min_length=1, max_length=64)
    price_inr: float
    eta_hours: float
    window_minutes: Optional[int] = Field(default=None, ge=MIN_WINDOW_MINUTES, le=MAX_WINDOW_MINUTES)

    @field_validator("supplier_id")
    @classmethod
    def _no_personal_id(cls, value: str) -> str:
        if security.contains_personal(value):
            raise ValueError("supplier_id must be an identifier, not a personal detail")
        return value


def _error(exc: AuctionError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={"error": {"code": exc.code, "message": exc.message, "fields": {}}},
    )


@router.post("/{request_id}/bids", status_code=201)
def post_bid(request_id: str, body: BidIn):
    try:
        result = submit_bid(get_store(), request_id, body.supplier_id, body.price_inr,
                            body.eta_hours, datetime.now(_UTC), body.window_minutes)
    except AuctionError as exc:
        return _error(exc)
    return result


@router.post("/{request_id}/close")
def post_close(request_id: str):
    try:
        return close_auction(get_store(), request_id, datetime.now(_UTC))
    except AuctionError as exc:
        return _error(exc)
