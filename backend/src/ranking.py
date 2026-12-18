"""SpareSetu ranking: distance, ETA, urgency-aware scoring and supplier ranking.

Standard library only. Owned by agent P5 (see CONTRACT.md section 1).

Conventions
-----------
* Coordinates are (lat, lng) in decimal degrees.
* A coordinate pair is treated as MISSING if either value is None, not a finite
  number, out of range, or exactly 0. India never sits on the equator or the
  prime meridian, so a 0 is almost always a placeholder from a paper ledger.
* A missing location yields an infinite distance, so the supplier is excluded
  by the radius filter in ``rank_suppliers``.
* ``score_offer`` returns a float in [0, 1]. Higher is better.
"""

from __future__ import annotations

import math
from typing import Any, Iterable, Optional, Sequence, Tuple

EARTH_RADIUS_KM = 6371.0088

CITY_RADIUS_KM = 25.0          # trips up to this distance use the in-city speed
CITY_SPEED_KMH = 30.0
LONG_SPEED_KMH = 45.0
DEFAULT_DISPATCH_HOURS = 4.0   # used when a supplier gives no usable dispatch time

# Repair shops usually need to pull a part from a bench or ask the owner first.
DISPATCH_MULTIPLIER = {
    "factory": 1.0,
    "dealer": 1.0,
    "repair_shop": 1.5,
}

ETA_HORIZON_HOURS = 72.0       # an ETA at or beyond this scores 0 on speed
COST_HORIZON_KM = 150.0        # distance at or beyond this scores 0 on cost proxy
DEFAULT_RELIABILITY = 0.5      # neutral value when reliability is unknown

UNVERIFIED_FACTOR = 0.8        # multiplier applied to unverified suppliers
UNKNOWN_STOCK_FACTOR = 0.85    # multiplier when stock quantity is unknown
QTY_FAIL_CAP = 0.19            # a supplier that cannot cover qty stays below 0.2

# Weights per urgency for (eta, reliability, cost). Each row sums to 1.
# No price is passed in, so "cost" is a logistics proxy based on distance.
# planned gives cost the least weight of the three; line_down gives ETA the most.
URGENCY_WEIGHTS = {
    "line_down": (0.60, 0.25, 0.15),
    "critical": (0.45, 0.30, 0.25),
    "planned": (0.35, 0.45, 0.20),
}

DEFAULT_MAX_RADIUS_KM = 150.0


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _to_float(value: Any) -> Optional[float]:
    """Return a finite float, or None for anything unusable."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(number) or math.isinf(number):
        return None
    return number


def _to_int(value: Any) -> Optional[int]:
    """Return an int quantity, or None if unknown or unreadable."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    number = _to_float(value)
    if number is None:
        return None
    return int(round(number))


def _clamp01(value: float) -> float:
    if math.isnan(value):
        return 0.0
    return max(0.0, min(1.0, value))


def _valid_point(lat: Any, lng: Any) -> Optional[Tuple[float, float]]:
    """Return (lat, lng) as floats if the pair is a usable location, else None."""
    lat_f = _to_float(lat)
    lng_f = _to_float(lng)
    if lat_f is None or lng_f is None:
        return None
    if lat_f == 0.0 or lng_f == 0.0:
        return None  # placeholder, see module docstring
    if not (-90.0 <= lat_f <= 90.0) or not (-180.0 <= lng_f <= 180.0):
        return None
    return lat_f, lng_f


def _normalise_kind(kind: Any) -> str:
    text = str(kind or "").strip().lower().replace(" ", "_")
    return text if text in DISPATCH_MULTIPLIER else "dealer"


BLOCKED_FLAGS = ("counterfeit_flagged", "quarantined")


def _is_blocked(candidate: dict) -> bool:
    """True if the supplier is counterfeit-flagged or quarantined and must never be offered."""
    return any(bool(candidate.get(flag)) for flag in BLOCKED_FLAGS)


def _parse_request_point(point: Any) -> Optional[Tuple[float, float]]:
    if isinstance(point, dict):
        return _valid_point(point.get("lat"), point.get("lng"))
    if isinstance(point, (list, tuple)) and len(point) == 2:
        return _valid_point(point[0], point[1])
    return None


# --------------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------------- #
def haversine_km(lat1: Any, lng1: Any, lat2: Any, lng2: Any) -> float:
    """Great-circle distance in km. Returns ``math.inf`` if either point is missing."""
    p1 = _valid_point(lat1, lng1)
    p2 = _valid_point(lat2, lng2)
    if p1 is None or p2 is None:
        return math.inf

    phi1, phi2 = math.radians(p1[0]), math.radians(p2[0])
    dphi = phi2 - phi1
    dlmb = math.radians(p2[1] - p1[1])
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlmb / 2) ** 2
    a = min(1.0, max(0.0, a))
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(a))


def estimate_eta_hours(distance_km: Any, kind: Any, avg_dispatch_hours: Any) -> float:
    """Estimated hours from request to arrival: travel time plus dispatch time.

    Travel speed is 30 km/h within the city radius and 45 km/h beyond it.
    Repair shops take 1.5x as long to dispatch. An unknown distance returns
    ``math.inf``. An unknown dispatch time uses ``DEFAULT_DISPATCH_HOURS``.
    """
    distance = _to_float(distance_km)
    if distance is None:
        return math.inf
    distance = max(0.0, distance)

    speed = CITY_SPEED_KMH if distance <= CITY_RADIUS_KM else LONG_SPEED_KMH
    travel_hours = distance / speed

    dispatch = _to_float(avg_dispatch_hours)
    if dispatch is None or dispatch < 0:
        dispatch = DEFAULT_DISPATCH_HOURS
    multiplier = DISPATCH_MULTIPLIER[_normalise_kind(kind)]

    return round(travel_hours + dispatch * multiplier, 2)


def score_offer(
    distance_km: Any,
    eta_hours: Any,
    reliability: Any,
    verified: Any,
    urgency: str,
    qty_ok: Any,
) -> float:
    """Score one offer in [0, 1]. Higher is better.

    * ETA, reliability and a distance-based cost proxy are combined using the
      weights for the urgency. ``line_down`` weights ETA most and ``planned``
      weights the cost proxy least.
    * Unverified suppliers are multiplied by ``UNVERIFIED_FACTOR``.
    * ``qty_ok`` False caps the score below 0.2 (``QTY_FAIL_CAP``).
    """
    if urgency not in URGENCY_WEIGHTS:
        raise ValueError(f"unknown urgency: {urgency!r}")
    w_eta, w_rel, w_cost = URGENCY_WEIGHTS[urgency]

    eta = _to_float(eta_hours)
    eta_score = 0.0 if eta is None else _clamp01(1.0 - max(0.0, eta) / ETA_HORIZON_HOURS)

    dist = _to_float(distance_km)
    cost_score = 0.0 if dist is None else _clamp01(1.0 - max(0.0, dist) / COST_HORIZON_KM)

    rel = _to_float(reliability)
    rel_score = DEFAULT_RELIABILITY if rel is None else _clamp01(rel)

    score = w_eta * eta_score + w_rel * rel_score + w_cost * cost_score

    if not bool(verified):
        score *= UNVERIFIED_FACTOR

    if not bool(qty_ok):
        score = min(score * 0.3, QTY_FAIL_CAP)

    return round(_clamp01(score), 4)


def rank_suppliers(
    request_point: Any,
    urgency: str,
    qty_needed: Any,
    candidates: Iterable[dict],
    max_radius_km: float = DEFAULT_MAX_RADIUS_KM,
) -> list[dict]:
    """Rank candidate suppliers for one request, best first.

    Each candidate dict needs: supplier_id, kind, lat, lng, reliability_score,
    avg_dispatch_hours, verified, stock_qty (int or None).

    Returned dicts are copies of the candidate with these keys added:
    distance_km, eta_hours, score, reasons (list of str), qty_ok (bool),
    stock_unknown (bool).

    * Suppliers beyond ``max_radius_km`` are excluded, as are suppliers with a
      missing or invalid location.
    * ``stock_qty`` None means unknown. The supplier is kept, scored with
      ``UNKNOWN_STOCK_FACTOR``, and flagged.
    * An invalid request point returns an empty list.
    """
    if urgency not in URGENCY_WEIGHTS:
        raise ValueError(f"unknown urgency: {urgency!r}")
    qty = _to_int(qty_needed)
    if qty is None or qty < 1:
        raise ValueError(f"qty_needed must be a positive integer, got {qty_needed!r}")
    radius = _to_float(max_radius_km)
    if radius is None or radius <= 0:
        raise ValueError(f"max_radius_km must be a positive number, got {max_radius_km!r}")

    origin = _parse_request_point(request_point)
    if origin is None:
        return []

    ranked: list[dict] = []
    for candidate in candidates or []:
        if not isinstance(candidate, dict):
            continue

        if _is_blocked(candidate):
            continue  # counterfeit-flagged or quarantined suppliers are never offered

        point = _valid_point(candidate.get("lat"), candidate.get("lng"))
        if point is None:
            continue  # missing location, cannot be ranked by distance

        distance = haversine_km(origin[0], origin[1], point[0], point[1])
        if distance > radius:
            continue

        kind = _normalise_kind(candidate.get("kind"))
        eta = estimate_eta_hours(distance, kind, candidate.get("avg_dispatch_hours"))
        reliability = _to_float(candidate.get("reliability_score"))
        verified = bool(candidate.get("verified"))

        stock = _to_int(candidate.get("stock_qty"))
        stock_unknown = stock is None
        qty_ok = True if stock_unknown else stock >= qty

        score = score_offer(distance, eta, reliability, verified, urgency, qty_ok)
        if stock_unknown:
            score = round(_clamp01(score * UNKNOWN_STOCK_FACTOR), 4)

        reasons: list[str] = [f"{distance:.1f} km away", f"ETA about {eta:.1f} h"]
        if reliability is not None:
            reasons.append(f"reliability {_clamp01(reliability):.2f}")
        if kind == "repair_shop":
            reasons.append("repair shop: dispatch time adjusted for bench work")
        if verified:
            reasons.append("verified supplier")
        else:
            reasons.append("unverified supplier: score penalised")
        if stock_unknown:
            reasons.append("stock quantity unknown: confirm before dispatch")
        elif not qty_ok:
            reasons.append(f"insufficient stock: {stock} available, {qty} needed")
        else:
            reasons.append(f"stock covers {qty} needed")
        if urgency == "line_down":
            reasons.append("line down: ETA weighted most")

        result = dict(candidate)
        result.update(
            {
                "distance_km": round(distance, 2),
                "eta_hours": eta,
                "score": score,
                "reasons": reasons,
                "qty_ok": qty_ok,
                "stock_unknown": stock_unknown,
            }
        )
        ranked.append(result)

    if urgency == "line_down":
        # A line is down: the fastest ETA ranks first, even if another supplier is
        # slightly cheaper or closer. Suppliers that cannot cover qty still go last.
        ranked.sort(
            key=lambda r: (
                not r["qty_ok"],
                r["eta_hours"],
                -r["score"],
                r["distance_km"],
                str(r.get("supplier_id", "")),
            )
        )
    else:
        ranked.sort(
            key=lambda r: (
                -r["score"],
                r["eta_hours"],
                r["distance_km"],
                str(r.get("supplier_id", "")),
            )
        )
    return ranked


# --------------------------------------------------------------------------- #
# Self-test
# --------------------------------------------------------------------------- #
if __name__ == "__main__":
    # Distance sanity checks
    assert haversine_km(18.5, 73.8, 18.5, 73.8) == 0.0
    pune_mumbai = haversine_km(18.52, 73.85, 19.07, 72.88)
    assert 110 < pune_mumbai < 130, pune_mumbai
    assert haversine_km(0, 0, 18.5, 73.8) == math.inf     # placeholder origin
    assert haversine_km(None, 73.8, 18.5, 73.8) == math.inf
    assert haversine_km(18.5, 73.8, 95.0, 73.8) == math.inf  # out of range

    # ETA checks
    assert estimate_eta_hours(20, "dealer", 2) == round(20 / 30 + 2, 2)   # in-city 30 km/h
    assert estimate_eta_hours(90, "dealer", 2) == round(90 / 45 + 2, 2)   # longer 45 km/h
    assert estimate_eta_hours(20, "repair_shop", 2) == round(20 / 30 + 3, 2)  # 1.5x dispatch
    assert estimate_eta_hours(10, "dealer", None) == round(10 / 30 + DEFAULT_DISPATCH_HOURS, 2)
    assert estimate_eta_hours(None, "dealer", 2) == math.inf

    # Scoring checks
    best = score_offer(5, 1, 0.95, True, "line_down", True)
    worse_eta = score_offer(5, 40, 0.95, True, "line_down", True)
    assert best > worse_eta
    assert 0.0 <= best <= 1.0
    assert score_offer(5, 1, 0.95, False, "line_down", True) < best      # unverified penalty
    assert score_offer(5, 1, 0.95, True, "planned", False) < 0.2         # qty fail cap
    assert score_offer(None, None, None, None, "planned", True) >= 0.0
    try:
        score_offer(5, 1, 0.9, True, "whenever", True)
        raise AssertionError("expected ValueError for unknown urgency")
    except ValueError:
        pass

    # Ranking checks
    request = (18.76, 73.86)  # MIDC Chakan
    candidates = [
        {"supplier_id": "S-1", "kind": "dealer", "lat": 18.75, "lng": 73.90,
         "reliability_score": 0.9, "avg_dispatch_hours": 2, "verified": True, "stock_qty": 10},
        {"supplier_id": "S-2", "kind": "repair_shop", "lat": 18.70, "lng": 73.95,
         "reliability_score": 0.95, "avg_dispatch_hours": 1, "verified": True, "stock_qty": 5},
        {"supplier_id": "S-3", "kind": "factory", "lat": 18.80, "lng": 73.80,
         "reliability_score": 0.6, "avg_dispatch_hours": 3, "verified": False, "stock_qty": 1},
        {"supplier_id": "S-4", "kind": "dealer", "lat": 18.77, "lng": 73.87,
         "reliability_score": 0.8, "avg_dispatch_hours": 1, "verified": True, "stock_qty": None},
        {"supplier_id": "S-5", "kind": "dealer", "lat": 0, "lng": 0,
         "reliability_score": 0.9, "avg_dispatch_hours": 1, "verified": True, "stock_qty": 9},
        {"supplier_id": "S-6", "kind": "dealer", "lat": None, "lng": 73.9,
         "reliability_score": 0.9, "avg_dispatch_hours": 1, "verified": True, "stock_qty": 9},
        {"supplier_id": "S-7", "kind": "dealer", "lat": 21.06, "lng": 79.06,  # Nagpur, far
         "reliability_score": 0.9, "avg_dispatch_hours": 1, "verified": True, "stock_qty": 9},
        "not a dict",
    ]
    ranked = rank_suppliers(request, "line_down", 2, candidates)
    ids = [r["supplier_id"] for r in ranked]
    assert "S-5" not in ids and "S-6" not in ids and "S-7" not in ids, ids
    assert ids[0] in ("S-1", "S-2", "S-4"), ids
    assert all(0.0 <= r["score"] <= 1.0 for r in ranked)
    # line_down orders by fastest ETA first (qty-short suppliers last)
    etas = [r["eta_hours"] for r in ranked if r["qty_ok"]]
    assert etas == sorted(etas), etas

    by_id = {r["supplier_id"]: r for r in ranked}
    assert by_id["S-4"]["stock_unknown"] is True
    assert any("unknown" in reason for reason in by_id["S-4"]["reasons"])
    assert by_id["S-3"]["qty_ok"] is False and by_id["S-3"]["score"] < 0.2
    assert "distance_km" in by_id["S-1"] and "eta_hours" in by_id["S-1"]
    assert "supplier_id" in by_id["S-1"]  # candidate fields are kept
    assert "score" not in candidates[3]  # input dicts must not be mutated

    # Radius filter: a 1 km radius keeps only suppliers within 1 km of the request
    tight = rank_suppliers(request, "planned", 1, candidates, max_radius_km=1.0)
    assert all(r["distance_km"] <= 1.0 for r in tight), tight
    assert "S-7" not in [r["supplier_id"] for r in tight]

    # Invalid inputs
    assert rank_suppliers((0, 0), "planned", 1, candidates) == []
    assert rank_suppliers(request, "planned", 1, []) == []
    try:
        rank_suppliers(request, "planned", 0, candidates)
        raise AssertionError("expected ValueError for qty 0")
    except ValueError:
        pass

    print("ranking.py self-test passed")
    for r in ranked:
        print(f"{r['supplier_id']:5} score={r['score']:.4f} "
              f"dist={r['distance_km']:.2f}km eta={r['eta_hours']:.2f}h "
              f"unknown_stock={r['stock_unknown']}")
