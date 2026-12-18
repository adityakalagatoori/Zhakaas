"""Live Downtime Cost Meter (feature, read-only).

Given a factory's line-stop start time and its `downtime_cost_per_hour_inr`, computes:
  - cost_so_far_inr        rupees lost from stopped_at until now
  - cost_per_minute_inr    burn rate
  - projected_cost_inr     total cost if the part arrives at the current median delivery time
  - target_cost_inr        total cost if the part arrives within the target window
  - saving_inr             projected_cost_inr - target_cost_inr (never negative)

The median restock time is the median request-to-delivery time over delivered requests in the
store (same definition as the ops KPI). With no delivered history it falls back to
BASELINE_WAIT_HOURS (72h, same as the ops KPI).

Mount with:  app.include_router(downtime_meter.router)
Route:       GET /api/v1/features/downtime/{factory_id}?stopped_at=<ISO-8601>&target_hours=<float>
"""

from __future__ import annotations

import statistics
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from .. import security
from ..store import Store, get_store

ROUTE_PREFIX = "/api/v1/features/downtime"
BASELINE_WAIT_HOURS = 72.0  # matches api.BASELINE_WAIT_HOURS (kept local to avoid importing api)
DEFAULT_TARGET_HOURS = 4.0
MAX_TARGET_HOURS = 168.0
MAX_FUTURE_SKEW_SECONDS = 300  # tolerate small client clock drift, as api.MAX_FUTURE_SKEW does
DELIVERED_TO = "delivered"

router = APIRouter(prefix=ROUTE_PREFIX)


class MeterError(ValueError):
    """Input problem. `code` and `field` feed the contract error shape."""

    def __init__(self, code: str, message: str, field: str) -> None:
        super().__init__(message)
        self.code = code
        self.field = field


# ----- time helpers -----
def _now() -> datetime:
    """Indirection so tests can pin the clock."""
    return datetime.now(timezone.utc)


def parse_ts(value: Any) -> Optional[datetime]:
    """Parse ISO-8601 (trailing Z allowed). Naive values are treated as UTC."""
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str):
        try:
            dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ----- median restock time -----
def request_delivery_hours(req: dict) -> Optional[float]:
    created = parse_ts(req.get("created_at"))
    if created is None:
        return None
    delivered_at = None
    for entry in req.get("history") or []:
        if isinstance(entry, dict) and entry.get("to") == DELIVERED_TO:
            delivered_at = parse_ts(entry.get("at"))
            break
    if delivered_at is None:
        delivered_at = parse_ts(req.get("updated_at"))
    if delivered_at is None:
        return None
    return max(0.0, (delivered_at - created).total_seconds() / 3600.0)


def median_delivery_hours(store: Store) -> tuple[float, str]:
    """Return (hours, source). source is 'history' or 'baseline'."""
    hours: list[float] = []
    for req in store.list("requests"):
        if req.get("status") not in ("delivered", "closed"):
            continue
        h = request_delivery_hours(req)
        if h is not None:
            hours.append(h)
    if hours:
        return round(statistics.median(hours), 2), "history"
    return BASELINE_WAIT_HOURS, "baseline"


# ----- pure computation -----
def compute_meter(rate_inr_per_hour: float, stopped_at: Optional[datetime], now: datetime,
                  restock_hours: float, target_hours: float = DEFAULT_TARGET_HOURS) -> dict:
    """Pure cost model. All money values rounded to 2 decimals (INR)."""
    if rate_inr_per_hour < 0:
        raise MeterError("validation_failed", "downtime_cost_per_hour_inr must be >= 0",
                         "downtime_cost_per_hour_inr")
    if restock_hours < 0 or target_hours < 0:
        raise MeterError("validation_failed", "hours must be >= 0", "target_hours")

    if stopped_at is None:
        elapsed = 0.0  # no stop time known: the meter reads zero until one is supplied
    else:
        elapsed = max(0.0, (now - stopped_at).total_seconds() / 3600.0)

    cost_so_far = elapsed * rate_inr_per_hour
    projected_hours = max(elapsed, restock_hours)
    projected_cost = projected_hours * rate_inr_per_hour
    target_hours_total = max(elapsed, target_hours)
    target_cost = target_hours_total * rate_inr_per_hour
    saving = max(0.0, projected_cost - target_cost)

    return {
        "elapsed_hours": round(elapsed, 4),
        "cost_so_far_inr": round(cost_so_far, 2),
        "cost_per_minute_inr": round(rate_inr_per_hour / 60.0, 4),
        "restock_hours": round(restock_hours, 2),
        "projected_hours": round(projected_hours, 2),
        "projected_cost_inr": round(projected_cost, 2),
        "target_hours": round(target_hours, 2),
        "target_cost_inr": round(target_cost, 2),
        "saving_inr": round(saving, 2),
        "running": stopped_at is not None,
    }


# ----- HTTP -----
def _error(status: int, code: str, message: str, field: Optional[str] = None) -> JSONResponse:
    fields = {field: message} if field else {}
    return JSONResponse(status_code=status,
                        content={"error": {"code": code, "message": message, "fields": fields}})


def get_meter_store() -> Store:
    """FastAPI dependency. Tests override this with an InMemoryStore."""
    return get_store()


@router.get("/{factory_id}")
def downtime_meter(
    factory_id: str,
    stopped_at: Optional[str] = Query(default=None, max_length=64,
                                      description="ISO-8601 line stop start. Defaults to the factory's line_stopped_at."),
    target_hours: float = Query(default=DEFAULT_TARGET_HOURS, ge=0, le=MAX_TARGET_HOURS),
    store: Store = Depends(get_meter_store),
):
    if security.contains_personal(factory_id):
        return _error(400, "invalid_id", "factory_id must be an identifier", "factory_id")
    try:
        factory = store.get("factories", factory_id)
    except ValueError:
        return _error(404, "not_found", f"factory {factory_id} not found", "factory_id")
    if factory is None:
        return _error(404, "not_found", f"factory {factory_id} not found", "factory_id")

    now = _now()
    try:
        if stopped_at is not None:
            stop_dt = parse_ts(stopped_at)
            if stop_dt is None:
                raise MeterError("validation_failed", "stopped_at must be ISO-8601", "stopped_at")
            source = "query"
        elif factory.get("line_stopped_at"):
            stop_dt = parse_ts(factory.get("line_stopped_at"))
            if stop_dt is None:
                raise MeterError("validation_failed", "line_stopped_at is not ISO-8601", "line_stopped_at")
            source = "factory"
        else:
            stop_dt, source = None, "none"

        if stop_dt is not None and (stop_dt - now).total_seconds() > MAX_FUTURE_SKEW_SECONDS:
            raise MeterError("validation_failed", "stopped_at is in the future", "stopped_at")

        rate = factory.get("downtime_cost_per_hour_inr")
        if not isinstance(rate, (int, float)) or isinstance(rate, bool):
            raise MeterError("validation_failed", "factory has no downtime_cost_per_hour_inr",
                             "downtime_cost_per_hour_inr")
        restock_hours, restock_source = median_delivery_hours(store)
        meter = compute_meter(float(rate), stop_dt, now, restock_hours, target_hours)
    except MeterError as exc:
        return _error(422, exc.code, str(exc), exc.field)

    return security.scrub({
        "factory_id": factory["id"],
        "factory_name": factory.get("name"),
        "stopped_at": _iso(stop_dt) if stop_dt else None,
        "stopped_at_source": source,
        "rate_per_hour_inr": round(float(rate), 2),
        "generated_at": _iso(now),
        "restock_source": restock_source,
        **meter,
    })
