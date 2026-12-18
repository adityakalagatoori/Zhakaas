"""Supplier Trust Score (feature module, not part of the core CONTRACT.md surface).

Combines four signals about one supplier into a 0 to 100 score:

  delivery      on-time deliveries vs late deliveries and dispatch failures     (weight 0.45)
  stock         listings confirmed in stock vs listings later contradicted       (weight 0.25)
  acceptance    offers accepted vs declined                                      (weight 0.15)
  verification  verified flag                                                    (weight 0.15)

Each behavioural rate is a Beta-Binomial posterior mean with pseudo-count shrinkage toward a
neutral prior of 0.5:  p = (K * 0.5 + successes) / (K + trials), K = PRIOR_STRENGTH.
With no history every rate is 0.5, so a new supplier scores exactly 50. Few samples pull the
rate toward 0.5 in both directions, and the posterior never reaches 1.0, so a perfect record
rises but stays at or below 99. Verification is not penalised when absent (0.5 is neutral).

Everything is a pure function of stored data: no clock, no randomness, so the same store
contents always give the same score.

Attribution rules (documented because the contract leaves them implicit):
  * A request "served" by a supplier is one whose assigned_supplier_id is that supplier, or on
    which the supplier has an offer in state accepted or delivered.
  * A dispatch failure is a served request whose history contains a transition to
    dispatch_failed.
  * On-time = (first transition to delivered) - (first transition to accepted) <= eta_hours of the
    supplier's accepted offer. Deliveries missing either timestamp or the eta are not counted.
  * Stock confirmed = accepted or delivered offer whose request did not fail dispatch.
    Stock contradicted = offer on a request that later failed dispatch. Stock documents that carry
    stock_check "in_stock" or "out_of_stock" also count as confirmations or contradictions.

Mounted by the app as `router`. Expose it with
`app.include_router(trust.router)`; api.py is not edited by this module.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException

try:  # package import (backend.src.features.trust)
    from ..store import Store, get_store
    from ..security import contains_personal as security_contains_personal, scrub as security_scrub
except ImportError:  # pragma: no cover - executed as a top-level module
    from store import Store, get_store  # type: ignore
    from security import contains_personal as security_contains_personal, scrub as security_scrub  # type: ignore

VERSION = "trust-v1"
PRIOR_MEAN = 0.5
PRIOR_STRENGTH = 8.0  # K: pseudo-observations pulling every rate toward the neutral prior
WEIGHTS = {"delivery": 0.45, "stock": 0.25, "acceptance": 0.15, "verification": 0.15}
VERIFIED_VALUE = 1.0
UNVERIFIED_VALUE = 0.5  # neutral: absence of verification is not a penalty
Z_90 = 1.645  # two-sided 90% band
MAX_SCORE = 99  # a finite record can never justify 100
LOW_SAMPLES = 5
HIGH_SAMPLES = 20

ACCEPTED_STATES = frozenset({"accepted", "delivered"})
DECLINED_STATES = frozenset({"rejected"})
DELIVERED_STATUSES = frozenset({"delivered", "closed"})


@dataclass(frozen=True)
class Evidence:
    on_time: int = 0
    late: int = 0
    dispatch_failed: int = 0
    accepted: int = 0
    declined: int = 0
    stock_confirmed: int = 0
    stock_contradicted: int = 0


def _parse_ts(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _first_transition(history: list, to_state: str) -> Optional[datetime]:
    for entry in history:
        if isinstance(entry, dict) and entry.get("to") == to_state:
            ts = _parse_ts(entry.get("at"))
            if ts is not None:
                return ts
    return None


def _has_transition(history: list, to_state: str) -> bool:
    return any(isinstance(e, dict) and e.get("to") == to_state for e in history)


def collect_evidence(store: Store, supplier_id: str) -> Evidence:
    """Gather the raw counts for one supplier from the offers, requests and stock collections."""
    offers = store.query("offers", supplier_id=supplier_id)
    offers_by_request: dict[str, list[dict]] = {}
    for offer in offers:
        offers_by_request.setdefault(offer.get("request_id"), []).append(offer)

    accepted = sum(1 for o in offers if o.get("state") in ACCEPTED_STATES)
    declined = sum(1 for o in offers if o.get("state") in DECLINED_STATES)

    # Requests this supplier served (assigned, or holds an accepted/delivered offer).
    served: dict[str, dict] = {}
    for request in store.query("requests", assigned_supplier_id=supplier_id):
        served[request["id"]] = request
    for request_id, req_offers in offers_by_request.items():
        if request_id in served or not any(o.get("state") in ACCEPTED_STATES for o in req_offers):
            continue
        request = store.get("requests", request_id)
        if request is not None:
            served[request_id] = request

    on_time = late = dispatch_failed = 0
    stock_confirmed = stock_contradicted = 0
    for request_id, request in served.items():
        history = request.get("history") or []
        req_offers = offers_by_request.get(request_id, [])
        failed = _has_transition(history, "dispatch_failed")
        if failed:
            dispatch_failed += 1
            stock_contradicted += sum(1 for o in req_offers if o.get("state") in ACCEPTED_STATES)
            continue
        stock_confirmed += sum(1 for o in req_offers if o.get("state") in ACCEPTED_STATES)
        if request.get("status") not in DELIVERED_STATUSES:
            continue
        accepted_at = _first_transition(history, "accepted")
        delivered_at = _first_transition(history, "delivered")
        eta_offers = [o for o in req_offers if o.get("state") in ACCEPTED_STATES] or req_offers
        eta = next((o.get("eta_hours") for o in eta_offers if isinstance(o.get("eta_hours"), (int, float))), None)
        if accepted_at is None or delivered_at is None or eta is None:
            continue
        actual_hours = (delivered_at - accepted_at).total_seconds() / 3600.0
        if actual_hours <= float(eta):
            on_time += 1
        else:
            late += 1

    # Explicit stock checks, when a stock document carries one.
    for item in store.query("stock", supplier_id=supplier_id):
        check = item.get("stock_check")
        if check == "in_stock":
            stock_confirmed += 1
        elif check == "out_of_stock":
            stock_contradicted += 1

    return Evidence(
        on_time=on_time,
        late=late,
        dispatch_failed=dispatch_failed,
        accepted=accepted,
        declined=declined,
        stock_confirmed=stock_confirmed,
        stock_contradicted=stock_contradicted,
    )


def _posterior(successes: int, trials: int) -> float:
    """Beta posterior mean with pseudo-count shrinkage toward PRIOR_MEAN."""
    return (PRIOR_STRENGTH * PRIOR_MEAN + successes) / (PRIOR_STRENGTH + trials)


def compute_trust(store: Store, supplier_id: str, verified: bool) -> dict:
    """Score one supplier. `verified` is the supplier document's verified flag."""
    ev = collect_evidence(store, supplier_id)

    delivery_trials = ev.on_time + ev.late + ev.dispatch_failed
    acceptance_trials = ev.accepted + ev.declined
    stock_trials = ev.stock_confirmed + ev.stock_contradicted

    components = {
        "delivery": _posterior(ev.on_time, delivery_trials),
        "stock": _posterior(ev.stock_confirmed, stock_trials),
        "acceptance": _posterior(ev.accepted, acceptance_trials),
        "verification": VERIFIED_VALUE if verified else UNVERIFIED_VALUE,
    }
    composite = sum(WEIGHTS[k] * components[k] for k in WEIGHTS)
    # round first so floating-point noise cannot push a neutral 50.0 down to 49
    score = min(MAX_SCORE, max(0, math.floor(round(composite * 100, 6))))

    total_trials = delivery_trials + acceptance_trials + stock_trials
    half_width = min(40, round(100 * Z_90 * math.sqrt(0.25 / (PRIOR_STRENGTH + total_trials))))
    if total_trials < LOW_SAMPLES:
        level = "low"
    elif total_trials < HIGH_SAMPLES:
        level = "medium"
    else:
        level = "high"

    return {
        "supplier_id": supplier_id,
        "score": score,
        "band": {
            "level": level,
            "low": max(0, score - half_width),
            "high": min(100, score + half_width),
            "samples": total_trials,
        },
        "reasons": _reasons(ev, components, verified),
        "components": {k: round(v, 4) for k, v in components.items()},
        "evidence": asdict(ev),
        "prior": {"mean": PRIOR_MEAN, "strength": PRIOR_STRENGTH},
        "version": VERSION,
    }


def _reasons(ev: Evidence, components: dict, verified: bool) -> list[str]:
    """Exactly three plain-language reasons: delivery, acceptance/dispatch/stock, verification."""
    delivery_trials = ev.on_time + ev.late + ev.dispatch_failed
    if delivery_trials == 0:
        delivery = "No delivery history yet, so delivery is scored at the neutral prior."
    else:
        delivery = f"Delivered on time in {ev.on_time} of {delivery_trials} tracked deliveries."

    parts = []
    acceptance_trials = ev.accepted + ev.declined
    if acceptance_trials:
        parts.append(f"accepted {ev.accepted} of {acceptance_trials} offers")
    else:
        parts.append("no offers answered yet")
    if ev.dispatch_failed:
        parts.append(f"{ev.dispatch_failed} dispatch failure(s) on record")
    stock_trials = ev.stock_confirmed + ev.stock_contradicted
    if stock_trials:
        parts.append(f"stock confirmed in {ev.stock_confirmed} of {stock_trials} checks")
    middle = "; ".join(parts).capitalize() + "."

    if verified:
        verification = "Verified supplier, which adds about "
        verification += f"{round(WEIGHTS['verification'] * (VERIFIED_VALUE - UNVERIFIED_VALUE) * 100)} points."
    else:
        verification = (
            "Not verified yet. Unverified suppliers are scored neutrally, and verification would add about "
            f"{round(WEIGHTS['verification'] * (VERIFIED_VALUE - UNVERIFIED_VALUE) * 100)} points."
        )
    return [delivery, middle, verification]


def get_supplier_trust(store: Store, supplier_id: str) -> dict:
    """Return the trust payload, or raise KeyError when the supplier does not exist."""
    supplier = store.get("suppliers", supplier_id)
    if supplier is None:
        raise KeyError(supplier_id)
    return compute_trust(store, supplier_id, bool(supplier.get("verified")))


# ----- HTTP -----

def _store_dependency() -> Store:
    return get_store()


router = APIRouter(prefix="/api/v1/features/trust")


@router.get("/{supplier_id}")
def read_supplier_trust(supplier_id: str, st: Store = Depends(_store_dependency)) -> dict:
    if security_contains_personal(supplier_id):
        raise HTTPException(status_code=400, detail={"error": "invalid_id"})
    try:
        return security_scrub(get_supplier_trust(st, supplier_id))
    except (KeyError, ValueError):
        raise HTTPException(status_code=404, detail={"error": "not_found", "id": supplier_id})
