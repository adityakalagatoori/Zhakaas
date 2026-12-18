"""SpareSetu domain models (CONTRACT.md sections 2 and 3). Pydantic v2.

Timestamps are normalised to ISO-8601 UTC strings ending in ``Z``.
Phone numbers are never stored in full: ``Factory.contact_phone`` is masked on input.
"""

import math
import re
from datetime import datetime, timezone
from enum import Enum
from typing import Annotated, Any, ClassVar, Optional, Union

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

class IllegalTransition(Exception):
    """Raised when a request is moved along a transition the state machine forbids."""


# ---------------------------------------------------------------- enums

class Category(str, Enum):
    BEARING = "bearing"
    BELT = "belt"
    SENSOR = "sensor"
    VALVE = "valve"
    MOTOR = "motor"
    GEARBOX = "gearbox"
    SEAL = "seal"
    OTHER = "other"


class Unit(str, Enum):
    NOS = "nos"
    PCS = "pcs"
    PAIR = "pair"
    SET = "set"
    M = "m"
    KG = "kg"


class SupplierKind(str, Enum):
    FACTORY = "factory"
    DEALER = "dealer"
    REPAIR_SHOP = "repair_shop"


class StockSource(str, Enum):
    APP = "app"
    SHEET = "sheet"
    SMS = "sms"
    PHOTO = "photo"


class Urgency(str, Enum):
    LINE_DOWN = "line_down"
    CRITICAL = "critical"
    PLANNED = "planned"


class RequestStatus(str, Enum):
    OPEN = "open"
    MATCHED = "matched"
    HELD = "held"
    ACCEPTED = "accepted"
    DISPATCHED = "dispatched"
    DELIVERED = "delivered"
    CLOSED = "closed"
    NO_MATCH = "no_match"
    DISPATCH_FAILED = "dispatch_failed"
    CANCELLED = "cancelled"


class OfferState(str, Enum):
    OFFERED = "offered"
    HELD = "held"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    EXPIRED = "expired"
    DELIVERED = "delivered"


# ---------------------------------------------------------------- state machine (section 3)

_S = RequestStatus
_CANCEL_TARGETS = {"cancelled"}  # reachable from every state before delivered

TRANSITIONS: dict[str, frozenset[str]] = {
    _S.OPEN.value: frozenset({_S.MATCHED.value, _S.NO_MATCH.value} | _CANCEL_TARGETS),
    _S.MATCHED.value: frozenset({_S.HELD.value, _S.NO_MATCH.value} | _CANCEL_TARGETS),
    _S.NO_MATCH.value: frozenset({_S.OPEN.value} | _CANCEL_TARGETS),  # new stock appears
    _S.HELD.value: frozenset({_S.ACCEPTED.value, _S.MATCHED.value} | _CANCEL_TARGETS),  # MATCHED = hold expired
    _S.ACCEPTED.value: frozenset({_S.DISPATCHED.value, _S.DISPATCH_FAILED.value} | _CANCEL_TARGETS),
    _S.DISPATCH_FAILED.value: frozenset({_S.MATCHED.value} | _CANCEL_TARGETS),  # failed supplier excluded
    _S.DISPATCHED.value: frozenset({_S.DELIVERED.value, _S.DISPATCH_FAILED.value} | _CANCEL_TARGETS),  # EC-071
    _S.DELIVERED.value: frozenset({_S.CLOSED.value}),
    _S.CLOSED.value: frozenset(),
    _S.CANCELLED.value: frozenset(),
}

# Statuses that require an assigned supplier on the request.
_NEEDS_SUPPLIER = {_S.HELD, _S.ACCEPTED, _S.DISPATCHED, _S.DELIVERED}


# ---------------------------------------------------------------- field helpers

ID_PREFIXES: dict[str, str] = {
    "Cluster": "C-", "Factory": "F-", "Supplier": "S-", "Part": "P-",
    "StockItem": "ST-", "Request": "R-", "Offer": "O-",
}


def mask_phone(phone: str) -> str:
    """Return the phone with every digit masked except the last two, e.g. '9876543210' -> '********10'.

    Non-digit characters are dropped. Fewer than two digits yields '**'. Idempotent on masked input.
    """
    digits = re.sub(r"\D", "", phone or "")
    if len(digits) < 2:
        return "**"
    return "*" * (len(digits) - 2) + digits[-2:]


def _parse_ts(value: str) -> datetime:
    text = value.strip()
    if text[-1:] in ("Z", "z"):
        text = text[:-1] + "+00:00"
    return datetime.fromisoformat(text)


def normalize_timestamp(value: str) -> str:
    """Validate an ISO-8601 timestamp and return it in UTC with a trailing 'Z'. Naive values are taken as UTC."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("timestamp must be a non-empty ISO-8601 string")
    try:
        dt = _parse_ts(value)
    except ValueError as exc:
        raise ValueError(f"not an ISO-8601 timestamp: {value!r}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _store_phone(value: str) -> str:
    compact = value.strip().replace(" ", "")
    if "*" in compact:  # already masked: stars then at most two digits
        if not re.fullmatch(r"\*+\d{0,2}", compact):
            raise ValueError("masked phone must be asterisks followed by at most 2 digits")
        return compact
    digits = re.sub(r"\D", "", compact)
    if not 7 <= len(digits) <= 15:
        raise ValueError("phone must contain 7 to 15 digits")
    return mask_phone(digits)  # full number is never stored


Timestamp = Annotated[str, AfterValidator(normalize_timestamp)]
MaskedPhone = Annotated[str, AfterValidator(_store_phone)]
Latitude = Annotated[float, Field(ge=-90, le=90)]
Longitude = Annotated[float, Field(ge=-180, le=180)]
Unit01 = Annotated[float, Field(ge=0, le=1)]
NonNegFloat = Annotated[float, Field(ge=0)]


class _Base(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, validate_assignment=True)


class _Entity(_Base):
    ID_PREFIX: ClassVar[str] = ""
    REFS: ClassVar[dict[str, str]] = {}  # foreign-key field -> required id prefix
    id: str

    @model_validator(mode="after")
    def _check_refs(self) -> Any:
        for field, prefix in self.REFS.items():
            _check_prefix(getattr(self, field), prefix, field)
        return self

    @field_validator("id", check_fields=False)
    @classmethod
    def _check_id(cls, value: str) -> str:
        prefix = cls.ID_PREFIX
        if not re.fullmatch(re.escape(prefix) + r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            raise ValueError(f"id must start with {prefix!r} and contain 1-64 safe characters")
        return value


def _check_prefix(value: Optional[str], prefix: str, field: str) -> Optional[str]:
    if value is None:
        return value
    if not value.startswith(prefix) or len(value) <= len(prefix):
        raise ValueError(f"{field} must start with {prefix!r}")
    return value


# ---------------------------------------------------------------- entities

class Cluster(_Entity):
    ID_PREFIX: ClassVar[str] = ID_PREFIXES["Cluster"]
    name: str = Field(min_length=1, max_length=120)
    city: str = Field(min_length=1, max_length=80)
    lat: Latitude
    lng: Longitude


class Factory(_Entity):
    """Buyer that needs parts. ``contact_phone`` is stored masked (last 2 digits only)."""

    ID_PREFIX: ClassVar[str] = ID_PREFIXES["Factory"]
    REFS: ClassVar[dict[str, str]] = {"cluster_id": "C-"}
    name: str = Field(min_length=1, max_length=160)
    cluster_id: str
    lat: Latitude
    lng: Longitude
    nic_code: str = Field(pattern=r"^\d{4,6}$")
    contact_phone: Optional[MaskedPhone] = None
    downtime_cost_per_hour_inr: NonNegFloat


class Supplier(_Entity):
    """Anyone holding stock: factory, dealer or repair shop."""

    ID_PREFIX: ClassVar[str] = ID_PREFIXES["Supplier"]
    REFS: ClassVar[dict[str, str]] = {"cluster_id": "C-"}
    name: str = Field(min_length=1, max_length=160)
    kind: SupplierKind
    cluster_id: str
    lat: Latitude
    lng: Longitude
    verified: bool = False
    reliability_score: Unit01 = 0.5
    avg_dispatch_hours: NonNegFloat = 24.0


class Part(_Entity):
    """Canonical catalogue item. Aliases include Hindi and Marathi names."""

    ID_PREFIX: ClassVar[str] = ID_PREFIXES["Part"]
    canonical_name: str = Field(min_length=1, max_length=160)
    category: Category = Category.OTHER
    part_number: str = Field(min_length=1, max_length=80)
    aliases: list[str] = Field(default_factory=list, max_length=100)
    spec: dict[str, Union[int, float, str, bool]] = Field(default_factory=dict)
    unit: Unit = Unit.NOS

    @field_validator("aliases")
    @classmethod
    def _aliases(cls, values: list[str]) -> list[str]:
        seen: set[str] = set()
        out: list[str] = []
        for raw in values:
            text = " ".join(str(raw).split())
            if not text or len(text) > 160:
                continue  # drop blanks and absurdly long aliases
            key = text.casefold()
            if key not in seen:
                seen.add(key)
                out.append(text)
        return out

    @field_validator("spec")
    @classmethod
    def _spec(cls, values: dict[str, Any]) -> dict[str, Any]:
        for key, val in values.items():
            if not key.strip():
                raise ValueError("spec keys must be non-empty")
            if isinstance(val, float) and not math.isfinite(val):
                raise ValueError(f"spec value for {key!r} must be finite")
        return values


class StockItem(_Entity):
    """A supplier's listing. ``qty`` is None when the quantity is unknown."""

    ID_PREFIX: ClassVar[str] = ID_PREFIXES["StockItem"]
    REFS: ClassVar[dict[str, str]] = {"supplier_id": "S-", "part_id": "P-"}
    supplier_id: str
    raw_name: str = Field(min_length=1, max_length=300)
    part_id: Optional[str] = None
    part_number_raw: Optional[str] = Field(default=None, max_length=120)
    spec_raw: Optional[str] = Field(default=None, max_length=300)
    qty: Optional[int] = Field(default=None, ge=0)
    qty_raw: str = Field(default="", max_length=120)
    unit_raw: str = Field(default="", max_length=40)
    source: StockSource
    observed_at: Timestamp
    expires_at: Optional[Timestamp] = None
    confidence: Unit01 = 0.5

    @model_validator(mode="after")
    def _expiry_after_observation(self) -> "StockItem":
        if self.expires_at is not None and _parse_ts(self.expires_at) <= _parse_ts(self.observed_at):
            raise ValueError("expires_at must be after observed_at")
        return self


class HistoryEntry(_Base):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, validate_assignment=True, populate_by_name=True)
    at: Timestamp
    from_: Optional[str] = Field(default=None, alias="from")
    to: str
    actor: str = Field(min_length=1, max_length=100)
    note: str = Field(default="", max_length=500)

    @field_validator("to", "from_")
    @classmethod
    def _known_status(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in TRANSITIONS:
            raise ValueError(f"unknown request status {v!r}")
        return v


class Request(_Entity):
    """A factory's ask for a part. Status moves only along ``TRANSITIONS``."""

    ID_PREFIX: ClassVar[str] = ID_PREFIXES["Request"]
    REFS: ClassVar[dict[str, str]] = {"factory_id": "F-", "part_id": "P-", "assigned_supplier_id": "S-"}
    factory_id: str
    part_query: str = Field(min_length=1, max_length=500)
    part_id: Optional[str] = None
    qty_needed: int = Field(ge=1)
    urgency: Urgency
    status: RequestStatus = RequestStatus.OPEN
    created_at: Timestamp
    updated_at: Timestamp
    idempotency_key: str = Field(min_length=1, max_length=128)
    hold_expires_at: Optional[Timestamp] = None
    assigned_supplier_id: Optional[str] = None
    history: list[HistoryEntry] = Field(default_factory=list)

    @model_validator(mode="after")
    def _consistency(self) -> "Request":
        if _parse_ts(self.updated_at) < _parse_ts(self.created_at):
            raise ValueError("updated_at must not be before created_at")
        if self.status == RequestStatus.HELD and self.hold_expires_at is None:
            raise ValueError("held request needs hold_expires_at")
        if self.status in _NEEDS_SUPPLIER and self.assigned_supplier_id is None:
            raise ValueError(f"{self.status.value} request needs assigned_supplier_id")
        return self

    def transition_allowed(self, to: str) -> bool:
        """True if the state machine in CONTRACT section 3 permits moving from ``status`` to ``to``."""
        target = getattr(to, "value", to)
        if not isinstance(target, str):
            return False
        return target in TRANSITIONS.get(self.status.value, frozenset())

    def ensure_transition(self, to: str) -> None:
        """Raise ``IllegalTransition`` unless ``transition_allowed(to)``."""
        if not self.transition_allowed(to):
            raise IllegalTransition(f"{self.status.value} -> {getattr(to, 'value', to)} is not allowed")


class Offer(_Entity):
    """A supplier's answer to a request."""

    ID_PREFIX: ClassVar[str] = ID_PREFIXES["Offer"]
    REFS: ClassVar[dict[str, str]] = {"request_id": "R-", "supplier_id": "S-", "stock_item_id": "ST-"}
    request_id: str
    supplier_id: str
    stock_item_id: str
    qty: int = Field(ge=0)
    price_inr: NonNegFloat
    eta_hours: NonNegFloat
    distance_km: NonNegFloat
    score: NonNegFloat = 0.0
    state: OfferState = OfferState.OFFERED
