"""Substitution Advisor: when the exact part is not in stock nearby, suggest compatible alternates.

Owner: feature agent (substitution). Reads matcher.py (parse_spec, spec_compatible) and the
store collections `parts`, `stock`, `suppliers`. Nothing is written.

Flow for GET /api/v1/features/substitution/{part_id}?cluster_id=C-001 (cluster_id optional):
  1. Look up the requested part. Unknown id -> 404.
  2. If in-scope stock of the exact part exists (qty > 0, not expired), report it and stop.
  3. Otherwise consider every catalogue part of the SAME category that has in-scope stock,
     judge its critical spec fields against the requested part, and label it:
       safe                 every critical field verified and identical
       check_with_engineer  no hard conflict, but a field is within tolerance, differs in a
                            soft field (e.g. seal type), or is missing on one side
       do_not_substitute    a hard conflict (e.g. voltage outside tolerance, thread differs),
                            or nothing comparable could be verified
  4. Rank: risk (safe first), then score, then available quantity, then part id.

Scope: "nearby" is the supplier's cluster when cluster_id is given (clusters are the only
location grain in the data), otherwise every supplier in the store.
"""

from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from typing import Any, Mapping, Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from .. import matcher, security
from .. import store as store_mod

router = APIRouter(prefix="/api/v1/features/substitution", tags=["features"])

SAFE = "safe"
CHECK = "check_with_engineer"
BLOCKED = "do_not_substitute"
RISK_LABELS = {SAFE: "Safe", CHECK: "Check with engineer", BLOCKED: "Do not substitute"}
RISK_RANK = {SAFE: 0, CHECK: 1, BLOCKED: 2}
MAX_SUBSTITUTES = 20

# Numeric critical fields: (absolute tolerance, relative tolerance). Within tolerance but not
# equal -> check with engineer. Beyond tolerance -> hard conflict. Keys known to matcher
# (bore/od/width/voltage/rpm) are also gated by matcher.spec_compatible.
NUM_TOL: dict[str, tuple[float, float]] = {
    "bore_mm": (0.5, 0.0),
    "od_mm": (0.5, 0.0),
    "width_mm": (0.5, 0.0),
    "voltage_v": (0.0, 0.05),
    "rpm": (0.0, 0.10),
    "length_mm": (0.0, 0.01),
    "sensing_mm": (0.0, 0.0),
    "power_hp": (0.0, 0.02),
    "power_w": (0.0, 0.02),
    "poles": (0.0, 0.0),
    "phase": (0.0, 0.0),
    "ratio": (0.0, 0.02),
    "frame_mm": (0.0, 0.0),
    "id_mm": (0.5, 0.0),
    "cs_mm": (0.1, 0.0),
    "shaft_mm": (0.5, 0.0),
}

# Text critical fields. hard=True: any difference blocks. hard=False: difference needs engineer review.
TEXT_HARD: dict[str, bool] = {
    "section": True, "thread": True, "port": True, "ways": True, "normal": True,
    "output": True, "contact": True, "supply": True, "shield": False,
}

CRITICAL_FIELDS: dict[str, tuple[str, ...]] = {
    "bearing": ("bore_mm", "od_mm", "width_mm", "shield"),
    "belt": ("section", "length_mm"),
    "sensor": ("thread", "sensing_mm", "voltage_v", "output", "contact"),
    "valve": ("voltage_v", "supply", "port", "ways", "normal"),
    "motor": ("power_hp", "power_w", "poles", "phase", "voltage_v"),
    "gearbox": ("ratio", "frame_mm"),
    "seal": ("id_mm", "cs_mm", "shaft_mm", "bore_mm", "width_mm"),
}

LABELS = {
    "bore_mm": "bore", "od_mm": "OD", "width_mm": "width", "voltage_v": "voltage",
    "rpm": "speed", "length_mm": "length", "sensing_mm": "sensing distance",
    "power_hp": "power", "power_w": "power", "poles": "poles", "phase": "phase",
    "ratio": "ratio", "frame_mm": "frame", "id_mm": "ID", "cs_mm": "cross-section",
    "shaft_mm": "shaft", "section": "section", "thread": "thread", "port": "port",
    "ways": "ways", "normal": "normal state", "output": "output", "contact": "contact",
    "supply": "supply type", "shield": "seal/shield",
}
UNITS = {
    "bore_mm": "mm", "od_mm": "mm", "width_mm": "mm", "voltage_v": "V", "length_mm": "mm",
    "sensing_mm": "mm", "power_w": "W", "power_hp": "HP", "id_mm": "mm", "cs_mm": "mm",
    "shaft_mm": "mm", "frame_mm": "mm", "rpm": "rpm",
}


class PartNotFound(LookupError):
    """The requested part id is not in the catalogue."""


# --------------------------------------------------------------------------- spec normalisation

def _num(v: Any) -> Optional[float]:
    if isinstance(v, bool) or v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _text(v: Any) -> str:
    return matcher.normalize(str(v)) if v is not None else ""


def effective_spec(part: Mapping) -> dict[str, Any]:
    """Catalogue spec plus values derived from free text: voltage strings like '24VDC', bearing designations."""
    raw = part.get("spec") if isinstance(part, Mapping) else None
    spec: dict[str, Any] = {}
    if isinstance(raw, Mapping):
        spec = {k: v for k, v in raw.items() if isinstance(k, str) and k.strip()}

    # Voltage: numeric value, or a string such as "24VDC" / "230 V AC".
    if "voltage_v" not in spec:
        for vkey in ("voltage", "coil_v"):
            if vkey in spec:
                raw_v = spec[vkey]
                volts = _num(raw_v)
                if volts is None:
                    volts = _num(matcher.parse_spec(str(raw_v)).get("voltage_v"))
                if volts is not None:
                    spec["voltage_v"] = volts
                break
    if "supply" not in spec:
        for vkey in ("voltage", "coil_v"):
            if vkey in spec and isinstance(spec[vkey], str):
                low = spec[vkey].lower()
                if re.search(r"dc\b|vdc", low):
                    spec["supply"] = "DC"
                elif re.search(r"ac\b|vac", low):
                    spec["supply"] = "AC"
                break

    # Bearings: designation implies bore (e.g. 6205 -> 25 mm) when the catalogue spec omits it.
    if str(part.get("category", "")) == "bearing" and "bore_mm" not in spec:
        implied = matcher.parse_spec(str(part.get("canonical_name") or ""))
        if "bore_mm" in implied:
            spec["bore_mm"] = implied["bore_mm"]

    # Bearing seal variant from the part number suffix when the spec omits it.
    if str(part.get("category", "")) == "bearing" and "shield" not in spec:
        m = re.search(r"\b(2rs|zz|2z|c3)\b", _text(part.get("part_number")))
        if m:
            spec["shield"] = m.group(1).upper()
    return spec


# --------------------------------------------------------------------------- compatibility judgement

def _fmt(v: float) -> str:
    return str(int(v)) if float(v).is_integer() else f"{v:g}"


def judge(target_spec: Mapping, cand_spec: Mapping, category: str) -> dict[str, Any]:
    """Compare two effective specs. Returns risk, score, reasons (verified), checks, blockers."""
    fields = CRITICAL_FIELDS.get(category)
    if fields is None:  # "other" and unknown categories: every field either side carries
        fields = tuple(sorted(set(target_spec) | set(cand_spec)))

    reasons: list[str] = []
    checks: list[str] = []
    blockers: list[str] = []
    exact = 0
    close = 0
    considered = 0

    # Hard gate from matcher.spec_compatible on the numeric keys both sides carry.
    gate_t = {k: target_spec[k] for k in fields if k in target_spec and k in matcher_keys()}
    gate_c = {k: cand_spec[k] for k in fields if k in cand_spec and k in matcher_keys()}
    gate_ok, gate_reasons = matcher.spec_compatible(gate_t, gate_c)

    for key in fields:
        in_t, in_c = key in target_spec, key in cand_spec
        if not in_t and not in_c:
            continue  # not applicable to this category
        considered += 1
        label = LABELS.get(key, key)
        if not (in_t and in_c):
            side = "candidate" if in_t else "requested part"
            checks.append(f"{label} not recorded on {side}: confirm before use")
            continue

        numeric = key in NUM_TOL or (_num(target_spec[key]) is not None and _num(cand_spec[key]) is not None)
        if numeric:
            a, b = _num(target_spec[key]), _num(cand_spec[key])
            if a is None or b is None:
                checks.append(f"{label} is not numeric on one side: confirm before use")
                continue
            abs_tol, rel_tol = NUM_TOL.get(key, (0.0, 0.0))
            tol = max(abs_tol, rel_tol * max(abs(a), abs(b)))
            unit = UNITS.get(key, "")
            pair = f"{label} {_fmt(a)}{(' ' + unit) if unit else ''} vs {_fmt(b)}{(' ' + unit) if unit else ''}"
            if abs(a - b) == 0:
                exact += 1
                reasons.append(f"{label} {_fmt(a)}{(' ' + unit) if unit else ''} identical")
            elif abs(a - b) <= tol:
                close += 1
                checks.append(f"{pair}: within tolerance, confirm fit")
            else:
                blockers.append(f"{pair}: outside tolerance, must match")
        else:
            a, b = _text(target_spec[key]), _text(cand_spec[key])
            if a == b:
                exact += 1
                reasons.append(f"{label} {target_spec[key]} matches")
            elif TEXT_HARD.get(key, True):
                blockers.append(f"{label} {target_spec[key]} vs {cand_spec[key]}: must match")
            else:
                checks.append(f"{label} {target_spec[key]} vs {cand_spec[key]}: differs, confirm suitability")

    if not gate_ok and not blockers:
        # matcher's gate is authoritative; surface its reason if the field checks above missed it
        blockers.extend(gate_reasons)

    if blockers:
        risk, score = BLOCKED, 0.0
    elif exact == 0:
        risk, score = BLOCKED, 0.0
        blockers.append("no comparable critical specification on both parts")
    else:
        score = round((exact + 0.5 * close) / max(1, considered), 4)
        risk = CHECK if (checks or close) else SAFE

    return {"risk": risk, "score": score, "reasons": reasons, "checks": checks, "blockers": blockers}


def matcher_keys() -> set[str]:
    """Numeric keys matcher.spec_compatible knows about (its private tolerance table)."""
    return set(getattr(matcher, "_SPEC_TOL", {}).keys())


# --------------------------------------------------------------------------- stock scope

def _parse_ts(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _stock_index(store, now: datetime, cluster_id: Optional[str]) -> dict[str, list[dict]]:
    """part_id -> in-scope available listings (qty > 0, not expired, known supplier, in cluster)."""
    suppliers = {s["id"]: s for s in store.list("suppliers") if isinstance(s, Mapping) and "id" in s}
    index: dict[str, list[dict]] = {}
    for item in store.list("stock"):
        if not isinstance(item, Mapping):
            continue
        part_id = item.get("part_id")
        qty = item.get("qty")
        if not part_id or isinstance(qty, bool) or not isinstance(qty, int) or qty <= 0:
            continue
        expires = _parse_ts(item.get("expires_at"))
        if expires is not None and expires <= now:
            continue
        sup = suppliers.get(item.get("supplier_id"))
        if sup is None:
            continue
        if cluster_id is not None and sup.get("cluster_id") != cluster_id:
            continue
        index.setdefault(part_id, []).append({
            "supplier_id": sup["id"],
            "supplier_name": sup.get("name", ""),
            "cluster_id": sup.get("cluster_id"),
            "qty": qty,
            "expires_at": item.get("expires_at"),
        })
    return index


def _stock_summary(listings: list[dict]) -> dict[str, Any]:
    best = max(listings, key=lambda x: (x["qty"], x["supplier_id"]))
    return {
        "total_qty": sum(x["qty"] for x in listings),
        "suppliers": len({x["supplier_id"] for x in listings}),
        "best_supplier": dict(best),
    }


def _part_view(part: Mapping) -> dict[str, Any]:
    return {
        "part_id": part.get("id"),
        "canonical_name": part.get("canonical_name"),
        "part_number": part.get("part_number"),
        "category": part.get("category"),
        "spec": dict(part.get("spec") or {}),
    }


# --------------------------------------------------------------------------- public service

def advise(store, part_id: str, *, cluster_id: Optional[str] = None, now: Optional[datetime] = None) -> dict[str, Any]:
    """Build the substitution advice for one part. Raises ValueError for a bad id, PartNotFound if unknown."""
    now = now or datetime.now(timezone.utc)
    target = store.get("parts", part_id)  # raises ValueError for malformed ids
    if target is None:
        raise PartNotFound(part_id)

    stock = _stock_index(store, now, cluster_id)
    exact_listings = stock.get(part_id, [])
    out: dict[str, Any] = {
        "requested": _part_view(target),
        "scope": {"cluster_id": cluster_id, "as_of": now.strftime("%Y-%m-%dT%H:%M:%SZ")},
        "exact_in_stock": bool(exact_listings),
        "needs_substitute": not exact_listings,
        "exact_stock": (_stock_summary(exact_listings) if exact_listings else None),
        "substitutes": [],
        "summary": {"candidates": 0, SAFE: 0, CHECK: 0, BLOCKED: 0},
    }
    if exact_listings:
        return out

    target_spec = effective_spec(target)
    category = target.get("category")
    ranked: list[dict[str, Any]] = []
    for cand in store.list("parts"):
        if not isinstance(cand, Mapping) or cand.get("id") == part_id or cand.get("category") != category:
            continue
        listings = stock.get(cand.get("id"), [])
        if not listings:
            continue  # nothing to ship nearby, so not an actionable alternate
        verdict = judge(target_spec, effective_spec(cand), category)
        ranked.append({
            "part_id": cand.get("id"),
            "canonical_name": cand.get("canonical_name"),
            "part_number": cand.get("part_number"),
            "category": category,
            "risk": verdict["risk"],
            "risk_label": RISK_LABELS[verdict["risk"]],
            "score": verdict["score"],
            "reasons": verdict["reasons"],
            "checks": verdict["checks"],
            "blockers": verdict["blockers"],
            "stock": _stock_summary(listings),
        })

    ranked.sort(key=lambda r: (RISK_RANK[r["risk"]], -r["score"], -r["stock"]["total_qty"], str(r["part_id"])))
    for r in ranked:
        out["summary"]["candidates"] += 1
        out["summary"][r["risk"]] += 1
    out["substitutes"] = ranked[:MAX_SUBSTITUTES]
    return out


# --------------------------------------------------------------------------- HTTP

def get_store():
    return store_mod.get_store()


@router.get("/{part_id}")
def substitution_advice(
    part_id: str,
    cluster_id: Optional[str] = Query(default=None, max_length=64),
    store=Depends(get_store),
):
    if security.contains_personal(part_id) or security.contains_personal(cluster_id):
        raise HTTPException(status_code=400, detail="invalid part id")
    try:
        return security.scrub(advise(store, part_id, cluster_id=cluster_id or None))
    except PartNotFound:
        raise HTTPException(status_code=404, detail="part not found")
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid part id")
