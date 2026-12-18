"""Counterfeit and anomaly check for a supplier listing (feature module).

Before a listing is shown as available it is screened against five rules:

1. ``price_below_cluster_median``: price under 40 percent of the median price of
   comparable peer listings for the same part (needs at least 3 priced peers).
2. ``part_number_format``: part number matches no known pattern for its category.
3. ``duplicate_listing``: another supplier posted the same part text with the same
   observation timestamp (copy-paste fraud).
4. ``quantity_jump``: quantity rose more than 10x versus the same supplier's last
   listing for that part within the previous 24 hours.
5. ``supplier_review_flag``: the supplier carries the ``counterfeit_flagged`` review flag.

The result is a risk score (0-100), reasons, and a recommended action:
``show``, ``show_with_warning`` or ``hide_pending_review``.

This module only flags a listing for human review. It never names or accuses a
supplier; reason messages describe the listing pattern, not a party.

Mounted by the app as ``router`` (prefix ``/api/v1/features/anomaly``). Not wired into
``backend/src/api.py`` by this module.
"""

from __future__ import annotations

import json
import re
import statistics
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .. import security as security_mod

router = APIRouter(prefix="/api/v1/features/anomaly")

# ---------------------------------------------------------------- tunables

PRICE_RATIO_FLOOR = 0.40          # price below 40 percent of cluster median is suspicious
MIN_PRICE_COMPARABLES = 3         # need this many priced peers before the price rule applies
QTY_JUMP_FACTOR = 10.0            # quantity more than 10x the previous listing is suspicious
QTY_JUMP_WINDOW = timedelta(hours=24)
MAX_PEERS = 500

WEIGHTS = {
    "price_below_cluster_median": 35,
    "part_number_format": 25,
    "duplicate_listing": 60,
    "quantity_jump": 30,
    "supplier_review_flag": 70,
}

WARN_AT = 25
HIDE_AT = 60

ACTION_SHOW = "show"
ACTION_WARN = "show_with_warning"
ACTION_HIDE = "hide_pending_review"

CATEGORIES = ("bearing", "belt", "sensor", "valve", "motor", "gearbox", "seal", "other")

# Known part-number patterns per category (matched against the upper-cased, trimmed value).
PART_NUMBER_PATTERNS: dict[str, tuple[re.Pattern[str], ...]] = {
    "bearing": (
        re.compile(r"^\d{4,5}(-[A-Z0-9]{1,4})?$"),                              # 6000, 30205, 6205-2RS
        re.compile(r"^(NU|UCP)\d{3}(-[A-Z0-9]{1,4})?$"),                        # NU205, UCP205
    ),
    "belt": (
        re.compile(r"^[ABCDEX]-\d{3,4}$"),                                      # A-1016, B-2540
        re.compile(r"^SP[ABCZ]-\d{3,4}$"),                                      # SPZ-1250
        re.compile(r"^HTD-\d+M-\d{3,4}$"),                                      # HTD-8M-1200
    ),
    "sensor": (re.compile(r"^[A-Z]{2,5}(-[A-Z0-9.]+)+$"),),                     # PROX-M12-NPN-NO-4MM
    "valve": (re.compile(r"^SV-\d/\d(-[A-Z0-9/.]+)+$"),),                       # SV-3/2-G1/2-24VDC
    "motor": (
        re.compile(r"^(IM|SPM)-\d+(\.\d+)?HP-\dP$"),                            # IM-5HP-4P
        re.compile(r"^SRV-\d+(\.\d+)?W$"),                                      # SRV-750W
    ),
    "gearbox": (re.compile(r"^GB-[A-Z0-9-]+-\d+:\d+$"),),                       # GB-HX-100-1:10
    "seal": (
        re.compile(r"^OR-\d+X\d+(\.\d+)?$"),                                    # OR-25X2.5
        re.compile(r"^TC-\d+X\d+X\d+(\.\d+)?$"),                                # TC-25X40X7
        re.compile(r"^MS-\d+$"),
        re.compile(r"^LSK-\d+$"),
    ),
    "other": (re.compile(r"^[A-Z0-9][A-Z0-9./:-]*$"),),                         # lenient catch-all
}


# ---------------------------------------------------------------- models

class ListingIn(BaseModel):
    """One supplier listing (or a peer listing used as comparison context)."""

    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(default=None, max_length=64)
    supplier_id: str = Field(min_length=1, max_length=64)
    part_id: Optional[str] = Field(default=None, max_length=64)
    category: Optional[str] = None
    raw_name: str = Field(default="", max_length=300)
    part_number: Optional[str] = Field(default=None, max_length=64)
    qty: Optional[int] = Field(default=None, ge=0, le=1_000_000)
    price_inr: Optional[float] = Field(default=None, ge=0, le=100_000_000)
    observed_at: str = Field(min_length=1, max_length=40)

    @field_validator("id", "supplier_id", "part_id", "part_number")
    @classmethod
    def _no_personal_ids(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and security_mod.contains_personal(value):
            raise ValueError("ids and part numbers must not be personal details")
        return value

    @field_validator("category")
    @classmethod
    def _known_category(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        value = value.strip().lower()
        if value not in CATEGORIES:
            raise ValueError(f"category must be one of {', '.join(CATEGORIES)}")
        return value

    @field_validator("observed_at")
    @classmethod
    def _iso_timestamp(cls, value: str) -> str:
        parse_iso(value)  # raises ValueError if malformed
        return value


class CheckRequest(BaseModel):
    """Body for POST /check: one listing plus optional context."""

    model_config = ConfigDict(extra="forbid")

    listing: ListingIn
    peers: list[ListingIn] = Field(default_factory=list, max_length=MAX_PEERS)
    # Review flag for the listing's supplier. When omitted it is looked up in the
    # synthetic world file; unknown suppliers are treated as not flagged.
    counterfeit_flagged: Optional[bool] = None


# ---------------------------------------------------------------- helpers

def parse_iso(value: str) -> datetime:
    """Parse an ISO-8601 timestamp; naive values are taken as UTC."""
    text = value.strip()
    if text[-1:] in ("Z", "z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(f"not an ISO-8601 timestamp: {value!r}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _norm_text(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).upper()


def _norm_part_number(value: Optional[str]) -> str:
    return re.sub(r"[\s_]+", "", (value or "").strip()).upper()


def part_number_matches(part_number: str, category: Optional[str]) -> bool:
    """True when the part number fits a known pattern for ``category`` (or any category if None)."""
    value = _norm_part_number(part_number)
    if not value:
        return True  # nothing to check; absence is not an anomaly on its own
    categories = [category] if category else list(PART_NUMBER_PATTERNS)
    for cat in categories:
        for pattern in PART_NUMBER_PATTERNS.get(cat, ()):
            if pattern.match(value):
                return True
    return False


def _same_part(a: ListingIn, b: ListingIn) -> bool:
    """Two listings refer to the same part when their part_id matches, or else their part numbers match."""
    if a.part_id and b.part_id:
        return a.part_id == b.part_id
    pa, pb = _norm_part_number(a.part_number), _norm_part_number(b.part_number)
    return bool(pa) and pa == pb


def _reason(rule: str, message: str) -> dict[str, Any]:
    return {"rule": rule, "weight": WEIGHTS[rule], "message": message}


# ---------------------------------------------------------------- rules

def rule_price(listing: ListingIn, peers: list[ListingIn]) -> tuple[Optional[dict], str]:
    if listing.price_inr is None:
        return None, "skipped: no price"
    comparables = [
        p.price_inr for p in peers
        if p.price_inr is not None and p.price_inr > 0 and _same_part(listing, p)
    ]
    if len(comparables) < MIN_PRICE_COMPARABLES:
        return None, "skipped: fewer than 3 priced comparables"
    median = statistics.median(comparables)
    if median <= 0:
        return None, "skipped: zero median"
    if listing.price_inr < PRICE_RATIO_FLOOR * median:
        pct = round(100 * listing.price_inr / median)
        return _reason(
            "price_below_cluster_median",
            f"Price is {pct}% of the cluster median for this part (threshold 40%).",
        ), "flagged"
    return None, "passed"


def rule_part_number(listing: ListingIn) -> tuple[Optional[dict], str]:
    if not _norm_part_number(listing.part_number):
        return None, "skipped: no part number"
    if part_number_matches(listing.part_number or "", listing.category):
        return None, "passed"
    scope = f"the {listing.category} category" if listing.category else "any known category"
    return _reason(
        "part_number_format",
        f"Part number format does not match any known pattern for {scope}.",
    ), "flagged"


def rule_duplicate(listing: ListingIn, peers: list[ListingIn]) -> tuple[Optional[dict], str]:
    ts = parse_iso(listing.observed_at)
    name = _norm_text(listing.raw_name)
    pn = _norm_part_number(listing.part_number)
    for peer in peers:
        if peer.supplier_id == listing.supplier_id:
            continue
        if parse_iso(peer.observed_at) != ts:
            continue
        same_text = bool(name) and _norm_text(peer.raw_name) == name
        same_pn = bool(pn) and _norm_part_number(peer.part_number) == pn
        if same_text or same_pn:
            return _reason(
                "duplicate_listing",
                "An identical listing from another supplier was posted at the same time.",
            ), "flagged"
    return None, "passed"


def rule_quantity_jump(listing: ListingIn, peers: list[ListingIn]) -> tuple[Optional[dict], str]:
    if listing.qty is None:
        return None, "skipped: no quantity"
    ts = parse_iso(listing.observed_at)
    prior = [
        p for p in peers
        if p.supplier_id == listing.supplier_id
        and p.qty is not None
        and _same_part(listing, p)
        and ts - QTY_JUMP_WINDOW <= parse_iso(p.observed_at) < ts
    ]
    if not prior:
        return None, "skipped: no listing in the previous 24 hours"
    previous = max(prior, key=lambda p: parse_iso(p.observed_at))
    baseline = max(previous.qty or 0, 1)  # a zero baseline counts as 1 to avoid divide-by-zero
    ratio = listing.qty / baseline
    if ratio > QTY_JUMP_FACTOR:
        return _reason(
            "quantity_jump",
            f"Quantity rose {ratio:.0f}x within 24 hours (threshold 10x).",
        ), "flagged"
    return None, "passed"


def rule_supplier_flag(counterfeit_flagged: bool) -> tuple[Optional[dict], str]:
    if counterfeit_flagged:
        return _reason(
            "supplier_review_flag",
            "This supplier record carries a review flag; the listing is held until a reviewer clears it.",
        ), "flagged"
    return None, "passed"


# ---------------------------------------------------------------- evaluation

def _action_for(score: int) -> str:
    if score >= HIDE_AT:
        return ACTION_HIDE
    if score >= WARN_AT:
        return ACTION_WARN
    return ACTION_SHOW


def _level_for(score: int) -> str:
    if score >= HIDE_AT:
        return "high"
    if score >= WARN_AT:
        return "medium"
    return "low"


def check_listing(
    listing: ListingIn,
    peers: Optional[list[ListingIn]] = None,
    counterfeit_flagged: bool = False,
) -> dict[str, Any]:
    """Run all five rules on one listing and return score, reasons and recommended action."""
    peers = [p for p in (peers or []) if p.id != listing.id] if listing.id else list(peers or [])

    outcomes: dict[str, str] = {}
    reasons: list[dict[str, Any]] = []
    for name, (finding, status) in {
        "price_below_cluster_median": rule_price(listing, peers),
        "part_number_format": rule_part_number(listing),
        "duplicate_listing": rule_duplicate(listing, peers),
        "quantity_jump": rule_quantity_jump(listing, peers),
        "supplier_review_flag": rule_supplier_flag(counterfeit_flagged),
    }.items():
        outcomes[name] = status
        if finding is not None:
            reasons.append(finding)

    score = min(100, sum(r["weight"] for r in reasons))
    action = _action_for(score)
    return {
        "risk_score": score,
        "risk_level": _level_for(score),
        "recommended_action": action,
        "reasons": reasons,
        "rules": outcomes,
        "review_only": True,
        "note": (
            "Flags are for human review only. No supplier is accused by this check."
            if reasons else "No anomaly patterns found."
        ),
    }


def _lookup_supplier_flag(supplier_id: str) -> bool:
    """Read counterfeit_flagged from the synthetic world file. Missing data means not flagged."""
    path = Path(__file__).resolve().parents[3] / "data" / "synthetic" / "world.json"
    try:
        world = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    for sup in world.get("suppliers", []):
        if sup.get("id") == supplier_id:
            return bool(sup.get("counterfeit_flagged", False))
    return False


# ---------------------------------------------------------------- routes

@router.post("/check")
def post_check(body: CheckRequest) -> dict[str, Any]:
    flagged = body.counterfeit_flagged
    if flagged is None:
        flagged = _lookup_supplier_flag(body.listing.supplier_id)
    return security_mod.scrub(check_listing(body.listing, body.peers, counterfeit_flagged=flagged))
