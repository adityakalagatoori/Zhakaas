"""Demand Forecast and Reorder Advisor (feature module).

Reads a factory's request history from the `requests` collection, builds a daily demand
series per part, forecasts the next 30 days with Holt's linear method (level + trend, pure
Python), and recommends a reorder point and safety stock at a chosen service level.

Route (mounted by api.py, which this module does not edit):
    GET /api/v1/features/forecast/{factory_id}
        ?service_level=90|95|99   (default 95)
        &lead_time_days=1..90     (default 7)
        &as_of=YYYY-MM-DD         (default: latest request date of the factory)
        &on_hand=0..1000000       (units on hand per part, default 0)

Maths
    Holt linear:  l_t = a*y_t + (1-a)*(l_{t-1} + b_{t-1})
                  b_t = B*(l_t - l_{t-1}) + (1-B)*b_{t-1}
                  yhat_{T+h} = max(0, l_T + h*b_T)
    Safety stock: z * sigma_daily * sqrt(lead_time_days)
    Reorder point: expected demand over lead time + safety stock
    z: inverse standard normal CDF at the service level (90 -> 1.2816, 95 -> 1.6449, 99 -> 2.3263)
"""

from __future__ import annotations

import math
import re
import statistics
from datetime import date, datetime, timedelta, timezone
from statistics import NormalDist
from typing import Any, Optional, Sequence

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from .. import security
from .. import store as store_mod

router = APIRouter(prefix="/api/v1/features/forecast")

HORIZON_DAYS = 30          # forecast window shown to the procurement team
HISTORY_DAYS = 180         # daily buckets used to fit the model
ALPHA = 0.3                # Holt level smoothing
BETA = 0.1                 # Holt trend smoothing
SERVICE_LEVELS = (90, 95, 99)
DEFAULT_SERVICE_LEVEL = 95
DEFAULT_LEAD_TIME_DAYS = 7
MAX_LEAD_TIME_DAYS = 90
MAX_ON_HAND = 1_000_000
EXCLUDED_STATUSES = frozenset({"cancelled"})

_FACTORY_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")


# ----- pure maths -----

def z_score(service_level: int) -> float:
    """One-sided z-score for a cycle service level given as a percentage (90, 95 or 99)."""
    if service_level not in SERVICE_LEVELS:
        raise ValueError(f"service_level must be one of {SERVICE_LEVELS}")
    return NormalDist().inv_cdf(service_level / 100.0)


def holt_linear(
    series: Sequence[float],
    horizon: int,
    alpha: float = ALPHA,
    beta: float = BETA,
) -> list[float]:
    """Holt's linear (double exponential) smoothing forecast for `horizon` future steps.

    Initial level is the first observation; initial trend is the average step between
    the first and last observations, so a constant series has exactly zero trend and a
    flat forecast. Forecasts are floored at zero because demand cannot be negative.
    """
    if horizon < 0:
        raise ValueError("horizon must be >= 0")
    values = [float(v) for v in series]
    if not values:
        return [0.0] * horizon
    if not (0.0 < alpha <= 1.0) or not (0.0 < beta <= 1.0):
        raise ValueError("alpha and beta must be in (0, 1]")
    if len(values) == 1:
        return [max(0.0, values[0])] * horizon

    level = values[0]
    trend = (values[-1] - values[0]) / (len(values) - 1)
    for y in values[1:]:
        prev_level = level
        level = alpha * y + (1 - alpha) * (prev_level + trend)
        trend = beta * (level - prev_level) + (1 - beta) * trend
    return [max(0.0, level + h * trend) for h in range(1, horizon + 1)]


def _daily_series(dates: Sequence[date], as_of: date, days: int) -> list[float]:
    """Sum of quantities per day over the window (as_of - days, as_of], oldest first."""
    start = as_of - timedelta(days=days - 1)
    buckets = [0.0] * days
    for d, qty in dates:
        if start <= d <= as_of:
            buckets[(d - start).days] += qty
    return buckets


# ----- data access -----

def _parse_date(value: Any) -> Optional[date]:
    if not isinstance(value, str) or len(value) < 10:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def _as_qty(value: Any) -> float:
    try:
        qty = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(qty) or qty <= 0:
        return 0.0
    return qty


def _load_requests(factory_id: str) -> list[dict]:
    return store_mod.get_store().query("requests", factory_id=factory_id)


def _load_doc(collection: str, id_: Any) -> Optional[dict]:
    if not isinstance(id_, str) or not id_:
        return None
    return store_mod.get_store().get(collection, id_)


def _latest_supplier(requests: Sequence[dict]) -> Optional[str]:
    """Supplier on the most recent request that has one assigned."""
    best: Optional[tuple[str, str]] = None  # (created_at, supplier_id)
    for r in requests:
        sup = r.get("assigned_supplier_id")
        if not isinstance(sup, str) or not sup:
            continue
        stamp = str(r.get("created_at") or "")
        if best is None or stamp >= best[0]:
            best = (stamp, sup)
    return best[1] if best else None


# ----- core computation -----

def build_forecast(
    factory_id: str,
    requests: Sequence[dict],
    *,
    service_level: int = DEFAULT_SERVICE_LEVEL,
    lead_time_days: int = DEFAULT_LEAD_TIME_DAYS,
    as_of: Optional[date] = None,
    on_hand: int = 0,
    part_names: Optional[dict[str, dict]] = None,
) -> dict:
    """Pure function: request records in, forecast and reorder advice out.

    `part_names` maps part_id -> part document (canonical_name, unit); optional.
    Raises ValueError on invalid parameters. Never raises for empty history.
    """
    z = z_score(service_level)
    if not (1 <= lead_time_days <= MAX_LEAD_TIME_DAYS):
        raise ValueError(f"lead_time_days must be between 1 and {MAX_LEAD_TIME_DAYS}")
    if not (0 <= on_hand <= MAX_ON_HAND):
        raise ValueError(f"on_hand must be between 0 and {MAX_ON_HAND}")
    part_names = part_names or {}

    usable = [r for r in requests if r.get("status") not in EXCLUDED_STATUSES]
    dated = [(_parse_date(r.get("created_at")), r) for r in usable]
    dated = [(d, r) for d, r in dated if d is not None]

    if as_of is None:
        as_of = max((d for d, _ in dated), default=datetime.now(timezone.utc).date())

    # Group the in-window requests by part. Requests with no matched part are counted
    # separately so the team sees how much demand is not yet mapped to a catalogue part.
    by_part: dict[str, list[tuple[date, float]]] = {}
    latest_requests: dict[str, list[dict]] = {}
    unmatched = 0
    unmatched_qty = 0.0
    for d, r in dated:
        if d > as_of or d <= as_of - timedelta(days=HISTORY_DAYS):
            continue
        qty = _as_qty(r.get("qty_needed"))
        part_id = r.get("part_id")
        if not isinstance(part_id, str) or not part_id:
            unmatched += 1
            unmatched_qty += qty
            continue
        by_part.setdefault(part_id, []).append((d, qty))
        latest_requests.setdefault(part_id, []).append(r)

    horizon = max(HORIZON_DAYS, lead_time_days)
    parts_out: list[dict] = []
    for part_id in sorted(by_part):
        series = _daily_series(by_part[part_id], as_of, HISTORY_DAYS)
        if not any(series):
            continue
        mean_daily = statistics.fmean(series)
        sigma_daily = statistics.pstdev(series) if len(series) > 1 else 0.0
        fc_full = holt_linear(series, horizon)
        fc_30 = fc_full[:HORIZON_DAYS]
        demand_30 = sum(fc_30)
        demand_lead = sum(fc_full[:lead_time_days])
        safety_stock = z * sigma_daily * math.sqrt(lead_time_days)
        reorder_point = demand_lead + safety_stock
        target_stock = demand_30 + safety_stock
        order_qty = max(0, math.ceil(target_stock - on_hand))

        rate = fc_30[0] if fc_30 and fc_30[0] > 0 else mean_daily
        if order_qty == 0:
            before_date = None
        elif on_hand <= reorder_point or rate <= 0:
            before_date = as_of
        else:
            days_left = int((on_hand - reorder_point) // rate)
            before_date = as_of + timedelta(days=days_left)

        requests_for_part = latest_requests.get(part_id, [])
        supplier_id = _latest_supplier(requests_for_part)
        doc = part_names.get(part_id) or {}
        parts_out.append({
            "part_id": part_id,
            "part_name": doc.get("canonical_name") or part_id,
            "unit": doc.get("unit") or "nos",
            "requests_in_window": len(by_part[part_id]),
            "history_qty": round(sum(series), 2),
            "daily_mean": round(mean_daily, 4),
            "daily_stdev": round(sigma_daily, 4),
            "forecast_daily": [round(v, 3) for v in fc_30],
            "forecast_30d": round(demand_30, 2),
            "safety_stock": round(safety_stock, 2),
            "reorder_point": round(reorder_point, 2),
            "on_hand": on_hand,
            "recommendation": {
                "hold_units": order_qty,
                "supplier_id": supplier_id,
                "before_date": before_date.isoformat() if before_date else None,
                "text": _advice_text(
                    order_qty, doc.get("canonical_name") or part_id,
                    supplier_id, before_date,
                ),
            },
        })

    parts_out.sort(key=lambda p: (-p["forecast_30d"], p["part_id"]))
    total_hold = sum(p["recommendation"]["hold_units"] for p in parts_out)
    at_risk = sum(1 for p in parts_out if p["on_hand"] <= p["reorder_point"] and p["forecast_30d"] > 0)

    return {
        "factory_id": factory_id,
        "as_of": as_of.isoformat(),
        "method": "holt_linear",
        "params": {"alpha": ALPHA, "beta": BETA, "history_days": HISTORY_DAYS,
                   "horizon_days": HORIZON_DAYS},
        "service_level": service_level,
        "z_score": round(z, 4),
        "lead_time_days": lead_time_days,
        "service_level_options": [
            {"service_level": sl, "z_score": round(z_score(sl), 4)} for sl in SERVICE_LEVELS
        ],
        "summary": {
            "parts_forecast": len(parts_out),
            "forecast_30d_units": round(sum(p["forecast_30d"] for p in parts_out), 2),
            "units_to_hold": total_hold,
            "parts_at_risk": at_risk,
            "unmatched_requests": unmatched,
            "unmatched_qty": round(unmatched_qty, 2),
        },
        "parts": parts_out,
    }


def _advice_text(qty: int, part: str, supplier_id: Optional[str], before: Optional[date]) -> str:
    if qty == 0:
        return f"No hold needed for {part} over the next 30 days."
    who = supplier_id or "a verified supplier"
    when = before.isoformat() if before else "now"
    return f"Hold {qty} units of {part} at {who} before {when}."


def empty_result(factory_id: str, service_level: int, lead_time_days: int) -> dict:
    """Safe zero result for a factory with no usable history."""
    z = z_score(service_level)
    return {
        "factory_id": factory_id,
        "as_of": datetime.now(timezone.utc).date().isoformat(),
        "method": "holt_linear",
        "params": {"alpha": ALPHA, "beta": BETA, "history_days": HISTORY_DAYS,
                   "horizon_days": HORIZON_DAYS},
        "service_level": service_level,
        "z_score": round(z, 4),
        "lead_time_days": lead_time_days,
        "service_level_options": [
            {"service_level": sl, "z_score": round(z_score(sl), 4)} for sl in SERVICE_LEVELS
        ],
        "summary": {
            "parts_forecast": 0,
            "forecast_30d_units": 0.0,
            "units_to_hold": 0,
            "parts_at_risk": 0,
            "unmatched_requests": 0,
            "unmatched_qty": 0.0,
        },
        "parts": [],
    }


def _error(status: int, code: str, message: str, fields: Optional[dict] = None) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "message": message, "fields": fields or {}}},
    )


# ----- route -----

@router.get("/{factory_id}")
def get_forecast(
    factory_id: str,
    service_level: int = Query(DEFAULT_SERVICE_LEVEL),
    lead_time_days: int = Query(DEFAULT_LEAD_TIME_DAYS),
    as_of: Optional[str] = Query(None),
    on_hand: int = Query(0),
):
    if not _FACTORY_ID_RE.fullmatch(factory_id) or security.contains_personal(factory_id):
        return _error(400, "invalid_id", "factory_id is malformed", {"factory_id": "bad format"})
    if service_level not in SERVICE_LEVELS:
        return _error(400, "invalid_service_level", "service_level must be 90, 95 or 99",
                      {"service_level": f"got {service_level}"})
    if not (1 <= lead_time_days <= MAX_LEAD_TIME_DAYS):
        return _error(400, "invalid_lead_time",
                      f"lead_time_days must be between 1 and {MAX_LEAD_TIME_DAYS}",
                      {"lead_time_days": str(lead_time_days)})
    if not (0 <= on_hand <= MAX_ON_HAND):
        return _error(400, "invalid_on_hand",
                      f"on_hand must be between 0 and {MAX_ON_HAND}", {"on_hand": str(on_hand)})
    as_of_date: Optional[date] = None
    if as_of is not None:
        as_of_date = _parse_date(as_of)
        if as_of_date is None or as_of_date.isoformat() != as_of:
            return _error(400, "invalid_as_of", "as_of must be a YYYY-MM-DD date",
                          {"as_of": as_of})

    requests = _load_requests(factory_id)
    factory = _load_doc("factories", factory_id)
    if not requests and factory is None:
        return _error(404, "not_found", f"factory {factory_id} not found")
    if not requests:
        return empty_result(factory_id, service_level, lead_time_days)

    part_names: dict[str, dict] = {}
    for r in requests:
        pid = r.get("part_id")
        if isinstance(pid, str) and pid and pid not in part_names:
            doc = _load_doc("parts", pid)
            if doc is not None:
                part_names[pid] = doc

    return security.scrub(build_forecast(
        factory_id,
        requests,
        service_level=service_level,
        lead_time_days=lead_time_days,
        as_of=as_of_date,
        on_hand=on_hand,
        part_names=part_names,
    ))
