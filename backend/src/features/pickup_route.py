"""SpareSetu feature: Consolidated Pickup Planner.

One factory often needs parts from several nearby suppliers. Instead of one trip
per supplier, this module plans a single closed tour that starts at the factory,
visits every supplier once and returns to the factory.

Algorithm
---------
* Edge cost is travel TIME in hours, from ``ranking.estimate_eta_hours`` applied to
  the great-circle distance from ``ranking.haversine_km``. The tour is therefore
  the cheapest-in-time one this heuristic can find.
* Stops are first sorted by ``supplier_id`` so the result does not depend on the
  order the caller sent them in.
* Nearest-neighbour tour from the factory. Ties break on the sorted stop index.
* 2-opt improvement on the closed tour. The factory stays at position 0. Only
  strictly improving reversals are applied, so the 2-opt tour is never longer
  than the nearest-neighbour tour.
* Saving is measured against separate round trips, one per stop, each
  factory -> supplier -> factory.

Stops with a missing or invalid location are skipped and reported in ``skipped``.
Standard library plus pydantic (already a dependency of the API). Owned by the
pickup-route feature agent. ``ranking.py`` is read-only here.
"""

from __future__ import annotations

import math
from typing import Any, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import ranking, security

MAX_STOPS = 50
ROUND_KM = 2
ROUND_MIN = 1
_IMPROVE_EPS = 1e-9   # minimum hours saved for a 2-opt move to count
_MAX_PASSES = 1000    # hard stop for the 2-opt loop (never reached for MAX_STOPS)

router = APIRouter(prefix="/api/v1/features/route")


# --------------------------------------------------------------------------- #
# Pure planner
# --------------------------------------------------------------------------- #
def _leg_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    return ranking.haversine_km(a[0], a[1], b[0], b[1])


def _leg_hours(distance_km: float) -> float:
    """Pure travel hours for one leg, from the shared ETA rule (no dispatch time)."""
    return ranking.estimate_eta_hours(distance_km, "factory", 0)


def _tour_cost(order: list[int], cost: list[list[float]]) -> float:
    """Cost of the closed tour 0 -> order... -> 0. Index 0 is the factory."""
    seq = [0] + order + [0]
    return sum(cost[seq[k]][seq[k + 1]] for k in range(len(seq) - 1))


def _nearest_neighbour(cost: list[list[float]], n_stops: int) -> list[int]:
    """Visit order (stop indices 1..n_stops) built greedily from the factory."""
    remaining = set(range(1, n_stops + 1))
    order: list[int] = []
    current = 0
    while remaining:
        # min over (cost, index) keeps the choice deterministic on ties
        nxt = min(remaining, key=lambda j: (cost[current][j], j))
        order.append(nxt)
        remaining.remove(nxt)
        current = nxt
    return order


def _two_opt(order: list[int], cost: list[list[float]]) -> list[int]:
    """Improve a closed tour with 2-opt moves. Only strict improvements are accepted."""
    tour = [0] + list(order)          # full closed tour, factory at index 0
    m = len(tour)                     # m == n_stops + 1
    if m < 4:                         # 0 or 1 stop: nothing to reverse
        return list(order)

    for _ in range(_MAX_PASSES):
        improved = False
        for i in range(1, m - 1):
            for j in range(i + 1, m):
                a, b = tour[i - 1], tour[i]
                c = tour[j]
                d = tour[(j + 1) % m]          # wraps to the factory at the end
                if d == a:                     # degenerate edge pair, skip
                    continue
                old = cost[a][b] + cost[c][d]
                new = cost[a][c] + cost[b][d]
                if new < old - _IMPROVE_EPS:
                    tour[i:j + 1] = reversed(tour[i:j + 1])
                    improved = True
        if not improved:
            break
    return tour[1:]


def _round(value: float, digits: int) -> float:
    return round(value, digits)


def plan_route(
    factory: tuple[float, float],
    stops: list[dict[str, Any]],
) -> dict[str, Any]:
    """Plan one pickup tour from ``factory`` through ``stops`` and back.

    ``factory`` is (lat, lng). Each stop is a dict with ``supplier_id`` and
    ``lat``/``lng``, plus optional ``kind`` (default ``dealer``) and
    ``dispatch_hours`` (default 0; a per-stop pickup time).

    Raises ValueError if the factory location is invalid or ``stops`` has duplicate
    ids or more than ``MAX_STOPS`` entries.
    """
    origin = ranking._valid_point(factory[0], factory[1])
    if origin is None:
        raise ValueError("factory location is missing or invalid")
    if len(stops) > MAX_STOPS:
        raise ValueError(f"at most {MAX_STOPS} stops per plan, got {len(stops)}")

    seen: set[str] = set()
    valid: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for stop in stops:
        sid = str(stop.get("supplier_id", ""))
        if sid in seen:
            raise ValueError(f"duplicate supplier_id {sid!r}")
        seen.add(sid)
        point = ranking._valid_point(stop.get("lat"), stop.get("lng"))
        if point is None:
            skipped.append({"supplier_id": sid, "reason": "missing or invalid location"})
            continue
        valid.append({
            "supplier_id": sid,
            "lat": point[0],
            "lng": point[1],
            "kind": ranking._normalise_kind(stop.get("kind")),
            "dispatch_hours": max(0.0, ranking._to_float(stop.get("dispatch_hours")) or 0.0),
        })

    # Canonical order: result is independent of the caller's ordering.
    valid.sort(key=lambda s: s["supplier_id"])
    n = len(valid)
    points = [origin] + [(s["lat"], s["lng"]) for s in valid]

    # Cost matrix in hours, plus the km matrix for reporting.
    km = [[_leg_km(points[i], points[j]) for j in range(n + 1)] for i in range(n + 1)]
    cost = [[_leg_hours(km[i][j]) for j in range(n + 1)] for i in range(n + 1)]

    dispatch_min = [
        ranking.estimate_eta_hours(0.0, s["kind"], s["dispatch_hours"]) * 60.0 for s in valid
    ]

    nn_order = _nearest_neighbour(cost, n)
    best_order = _two_opt(nn_order, cost)
    nn_cost_hours = _tour_cost(nn_order, cost)
    opt_cost_hours = _tour_cost(best_order, cost)

    # Walk the final tour for per-leg detail.
    seq = [0] + best_order + [0]
    legs = []
    cum_km = 0.0
    total_km = 0.0
    travel_min = 0.0
    for k in range(len(seq) - 1):
        a, b = seq[k], seq[k + 1]
        leg_km = km[a][b]
        leg_min = cost[a][b] * 60.0
        total_km += leg_km
        travel_min += leg_min
        cum_km += leg_km
        legs.append((a, b, leg_km, leg_min, cum_km))

    stop_rows = []
    for a, b, leg_km, leg_min, cumulative in legs[:-1]:  # the last leg returns to factory
        idx = b  # 1-based into valid
        s = valid[idx - 1]
        stop_rows.append({
            "supplier_id": s["supplier_id"],
            "lat": s["lat"],
            "lng": s["lng"],
            "kind": s["kind"],
            "leg_km": _round(leg_km, ROUND_KM),
            "leg_minutes": _round(leg_min, ROUND_MIN),
            "cumulative_km": _round(cumulative, ROUND_KM),
        })
    # the return leg is the last one
    _, _, return_km, return_min, _ = legs[-1]

    total_dispatch = sum(dispatch_min[i - 1] for i in best_order)
    total_minutes = travel_min + total_dispatch

    # Separate trips: one round trip per stop, each with the same dispatch time.
    separate_km = sum(2 * km[0][j] for j in range(1, n + 1))
    separate_travel_min = sum(2 * cost[0][j] * 60.0 for j in range(1, n + 1))
    separate_minutes = separate_travel_min + total_dispatch
    saving_km = separate_km - total_km
    saving_min = separate_minutes - total_minutes
    saving_pct = (saving_km / separate_km * 100.0) if separate_km > 0 else 0.0

    return {
        "factory": {"lat": origin[0], "lng": origin[1]},
        "order": [valid[i - 1]["supplier_id"] for i in best_order],
        "stops": stop_rows,
        "return_leg_km": _round(return_km, ROUND_KM),
        "return_leg_minutes": _round(return_min, ROUND_MIN),
        "total_km": _round(total_km, ROUND_KM),
        "total_minutes": _round(total_minutes, ROUND_MIN),
        "travel_minutes": _round(travel_min, ROUND_MIN),
        "dispatch_minutes": _round(total_dispatch, ROUND_MIN),
        "nearest_neighbour_order": [valid[i - 1]["supplier_id"] for i in nn_order],
        "nearest_neighbour_km": _round(_km_of(nn_order, km), ROUND_KM),
        "nearest_neighbour_hours": _round(nn_cost_hours, 4),
        "two_opt_hours": _round(opt_cost_hours, 4),
        "separate_trips_km": _round(separate_km, ROUND_KM),
        "separate_trips_minutes": _round(separate_minutes, ROUND_MIN),
        "saving_km": _round(saving_km, ROUND_KM),
        "saving_minutes": _round(saving_min, ROUND_MIN),
        "saving_pct": _round(saving_pct, 1),
        "skipped": skipped,
        "algorithm": "nearest_neighbour+2opt",
    }


def _km_of(order: list[int], km: list[list[float]]) -> float:
    seq = [0] + order + [0]
    return sum(km[seq[k]][seq[k + 1]] for k in range(len(seq) - 1))


# --------------------------------------------------------------------------- #
# HTTP API
# --------------------------------------------------------------------------- #
class Point(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lat: Optional[float] = None
    lng: Optional[float] = None


class StopIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    supplier_id: str = Field(min_length=1, max_length=64)
    lat: Optional[float] = None
    lng: Optional[float] = None
    kind: Optional[str] = Field(default="dealer", max_length=32)
    dispatch_hours: Optional[float] = Field(default=0.0, ge=0.0, le=72.0)

    @field_validator("supplier_id")
    @classmethod
    def _no_personal_id(cls, value: str) -> str:
        if security.contains_personal(value):
            raise ValueError("supplier_id must be an identifier, not a personal detail")
        return value


class PlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    factory: Point
    stops: list[StopIn] = Field(default_factory=list, max_length=MAX_STOPS)


@router.post("/plan")
def plan(body: PlanRequest) -> dict[str, Any]:
    """Plan a consolidated pickup tour. Empty ``stops`` returns just the factory."""
    try:
        return security.scrub(plan_route(
            (body.factory.lat, body.factory.lng),
            [s.model_dump() for s in body.stops],
        ))
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


__all__ = ["router", "plan_route", "MAX_STOPS"]
