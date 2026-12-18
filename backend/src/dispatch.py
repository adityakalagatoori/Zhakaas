"""Connects a new request to stock: match the part, find in-date stock nearby, create offers.

This is the step that was missing: a request used to stay `open` forever, so no supplier was
ever offered a hold. `attach_offers` runs after `workflow.create_request`.

Flow:
  open -> matched   when at least one in-stock supplier offer is created
  open -> no_match  when no catalogue part reaches the confidence threshold, or no stock is in range

Offers are created in state `offered` with the ranking score. `workflow.transition(..., "held")`
then picks the best one (see workflow._pick_offer_to_hold).
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone
from typing import Any, Optional

from . import matcher, ranking, workflow

# Same threshold the API uses for request matching (api.MATCH_CONFIDENCE_THRESHOLD).
MATCH_CONFIDENCE_THRESHOLD = 0.8
OFFER_STATE = "offered"


def _parse(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    try:
        value = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


# Stock rows whose status marks them as no longer usable are never offered.
UNUSABLE_STOCK_STATUSES = frozenset({"stale", "expired"})


def _in_date(stock: dict, now: datetime) -> bool:
    expires = _parse(stock.get("expires_at"))
    return expires is None or expires > now


def _usable_status(stock: dict) -> bool:
    status = str(stock.get("status") or "").strip().lower()
    return status not in UNUSABLE_STOCK_STATUSES


def _offer_id(request_id: str, supplier_id: str, stock_id: str) -> str:
    digest = hashlib.sha256(f"{request_id}|{supplier_id}|{stock_id}".encode("utf-8")).hexdigest()
    return f"O-{digest[:24]}"


def _candidates(store, part_id: str, now: datetime) -> list[dict]:
    suppliers = {s["id"]: s for s in store.list("suppliers")}
    out: list[dict] = []
    for stock in store.list("stock", part_id=part_id):
        if not _in_date(stock, now) or not _usable_status(stock):
            continue
        qty = stock.get("qty")
        if qty is not None and qty <= 0:
            continue
        supplier = suppliers.get(stock.get("supplier_id"))
        if not supplier or supplier.get("counterfeit_flagged") or supplier.get("quarantined"):
            continue
        out.append({
            "supplier_id": supplier["id"],
            "stock_item_id": stock["id"],
            "kind": supplier.get("kind", "dealer"),
            "lat": supplier.get("lat"),
            "lng": supplier.get("lng"),
            "reliability_score": supplier.get("reliability_score", 0.5),
            "avg_dispatch_hours": supplier.get("avg_dispatch_hours", 4.0),
            "verified": bool(supplier.get("verified")),
            "stock_qty": qty,
        })
    return out


def attach_offers(store, request_id: str, now: datetime) -> dict[str, Any]:
    """Match the request's part, create ranked offers from nearby stock, and move the request on.

    Idempotent: a request that already has offers, or is past `open`, is returned unchanged.
    """
    at = now if now.tzinfo else now.replace(tzinfo=timezone.utc)
    req = store.get("requests", request_id)
    if req is None:
        raise workflow.NotFound(f"request {request_id} not found")
    if req.get("status") != workflow.OPEN:
        return req

    matches = matcher.match_text(req.get("part_query", ""), store.list("parts"))
    confident = [m for m in matches if m[1] >= MATCH_CONFIDENCE_THRESHOLD]
    if not confident:
        return workflow.transition(store, request_id, workflow.NO_MATCH, "system",
                                   "no catalogue part above confidence threshold", at)
    part = confident[0][0]
    part_id = part["id"] if isinstance(part, dict) else part.id

    factory = store.get("factories", req["factory_id"]) or {}
    point = (factory.get("lat"), factory.get("lng"))
    ranked = ranking.rank_suppliers(
        point, req.get("urgency", "planned"), req.get("qty_needed", 1),
        _candidates(store, part_id, at),
    )
    ranked = [r for r in ranked if r.get("qty_ok", True)]
    if not ranked:
        return workflow.transition(store, request_id, workflow.NO_MATCH, "system",
                                   "no in-stock supplier in range", at)

    def op(s):
        for r in ranked:
            doc = {
                "id": _offer_id(request_id, r["supplier_id"], r["stock_item_id"]),
                "request_id": request_id,
                "supplier_id": r["supplier_id"],
                "stock_item_id": r["stock_item_id"],
                "qty": min(r.get("stock_qty") or req.get("qty_needed", 1), req.get("qty_needed", 1)),
                "price_inr": None,
                "eta_hours": r.get("eta_hours"),
                "distance_km": r.get("distance_km"),
                "score": r.get("score"),
                "state": OFFER_STATE,
            }
            s.put("offers", doc["id"], doc)

    store.transact(op)
    req = store.get("requests", request_id)
    req["part_id"] = part_id
    store.put("requests", request_id, req)
    return workflow.transition(store, request_id, workflow.MATCHED, "system",
                               f"{len(ranked)} offer(s) created", at)
