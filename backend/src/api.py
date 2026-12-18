"""SpareSetu HTTP API (contract section 4, base path /api/v1).

Owned by P6. Depends on sibling modules by import:
  models (P1), matcher (P3), workflow (P4), ranking (P5), store (P7),
  ingest (P8), security (P10).

Response shapes (contract left these open):
  list endpoints   -> {"items": [...]}
  single records   -> the record object
  error responses  -> {"error": {"code", "message", "fields"}}
Every response carries an `X-Request-ID` header (incoming id reused when safe).
"""

from __future__ import annotations

import json
import logging
import re
import statistics
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, FastAPI, Header, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator
from pydantic import ValidationError as PydanticValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import dispatch, ingest, matcher, ranking, security, workflow
from . import store as store_mod
from .workflow import IllegalTransition
from .workflow import NotFound as WorkflowNotFound

logger = logging.getLogger("sparesetu.api")

API_PREFIX = "/api/v1"
REQUEST_ID_HEADER = "x-request-id"
REQUEST_ID_KEY = "sparesetu.request_id"

# Enumerations mirror CONTRACT.md sections 2 and 3.
REQUEST_STATUSES = (
    "open", "matched", "no_match", "held", "accepted", "dispatched",
    "delivered", "closed", "dispatch_failed", "cancelled",
)
URGENCIES = ("line_down", "critical", "planned")
STOCK_SOURCES = ("app", "sheet", "sms", "photo")
SHEET_SOURCES = ("sheet", "sms")

OPEN_STATUSES = ("open", "matched", "no_match", "dispatch_failed")
DELIVERED_STATUSES = ("delivered", "closed")

MATCH_CONFIDENCE_THRESHOLD = 0.8
STOCK_TTL = timedelta(days=7)
MAX_FUTURE_SKEW = timedelta(minutes=5)
BASELINE_WAIT_HOURS = 72.0  # assumed wait without a nearby match (ops KPI)
MAX_QTY = 1_000  # per-request maximum (edge case EC-038)
MAX_STOCK_QTY = 1_000_000

RATE_LIMIT_REQUESTS = 100  # per client IP per minute (edge case EC-076)
RATE_LIMIT_WINDOW_SECONDS = 60

PHONE_KEYS = frozenset({"contact_phone", "phone", "mobile", "phone_number"})
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{8,64}$")
_IDEM_RE = re.compile(r"^[A-Za-z0-9._:-]{8,128}$")
_ID_RE = r"^[A-Za-z]{1,3}-[A-Za-z0-9_-]{1,64}$"

# Personal identifiers that must never be accepted (contract section 7).
_PII_PATTERNS = (
    re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d(?:[\s-]?\d){8}(?!\d)"),  # Indian mobile
    re.compile(r"(?<!\d)\d{4}\s\d{4}\s\d{4}(?!\d)"),  # Aadhaar, spaced
    re.compile(r"(?<!\d)\d{11,18}(?!\d)"),  # Aadhaar / bank account runs
    re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b"),  # PAN
)
_PII_MESSAGE = "personal identifiers (phone, Aadhaar, PAN, bank account) are not accepted"

_UNIT_ALIASES = {
    "no": "nos", "nos": "nos", "nos.": "nos",
    "pc": "pcs", "pcs": "pcs", "piece": "pcs", "pieces": "pcs",
    "pair": "pair", "pairs": "pair", "pr": "pair", "prs": "pair",
    "set": "set", "sets": "set",
    "m": "m", "meter": "m", "meters": "m", "metre": "m", "metres": "m",
    "kg": "kg", "kgs": "kg", "kilo": "kg",
}
# Consent gate (CONTRACT.md section 7): POST /requests and POST /stock/import need X-Consent: true.
CONSENT_HEADER = "X-Consent"
_CONSENT_MESSAGE = "Consent is required: send header X-Consent: true to create a request or import stock."
_ERROR_CODES = {
    400: "bad_request",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    413: "payload_too_large",
    415: "bad_request",
    422: "validation_error",
    429: "rate_limited",
    500: "internal_error",
}


# --------------------------------------------------------------------------- helpers

def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def _parse_ts(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, str) and value:
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _as_dict(obj: Any) -> Any:
    if obj is None or isinstance(obj, (str, int, float, bool)):
        return obj
    if isinstance(obj, dict):
        return dict(obj)
    if hasattr(obj, "model_dump"):
        return obj.model_dump(mode="json")
    if hasattr(obj, "__dict__"):
        return dict(vars(obj))
    return obj


def _mask_pii(obj: Any) -> Any:
    """Recursively mask phone numbers in any outgoing payload (contract section 4)."""
    if isinstance(obj, dict):
        out = {}
        for key, value in obj.items():
            if key in PHONE_KEYS and isinstance(value, str) and value:
                # Already-masked values (stored form) are left as they are.
                out[key] = value if "*" in value else security.mask_phone(value)
            else:
                out[key] = _mask_pii(value)
        return out
    if isinstance(obj, (list, tuple)):
        return [_mask_pii(v) for v in obj]
    return obj


def _out(obj: Any) -> Any:
    return _mask_pii(_as_dict(obj) if not isinstance(obj, list) else [_as_dict(x) for x in obj])


def _items(rows: Any) -> dict:
    return {"items": _out(list(rows or []))}


def _error_body(code: str, message: str, fields: Optional[dict] = None) -> dict:
    return {"error": {"code": code, "message": message, "fields": fields or {}}}


def _error(status: int, message: str, fields: Optional[dict] = None,
           headers: Optional[dict] = None, code: Optional[str] = None) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content=_error_body(code or _ERROR_CODES.get(status, "error"), message, fields),
        headers=headers,
    )


def _has_consent(value: Optional[str]) -> bool:
    """True only for an explicit `X-Consent: true` header (case-insensitive, surrounding spaces ignored)."""
    return value is not None and value.strip().lower() == "true"


def _has_pii(value: str) -> bool:
    if any(p.search(value) for p in _PII_PATTERNS):
        return True
    return security.redact(value) != value  # P10 patterns: email, UPI, Aadhaar, phone, PAN


def _parse_qty(raw: Optional[str]) -> Optional[int]:
    if raw is None:
        return None
    m = re.fullmatch(r"\s*(\d{1,9})\s*", str(raw))
    if not m:
        return None  # ranges ("5-6"), words, blanks: left for ingest/review
    qty = int(m.group(1))
    return qty if qty <= MAX_STOCK_QTY else None


def _normalize_unit(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    return _UNIT_ALIASES.get(raw.strip().lower())


def _ensure_store(request: Request) -> Any:
    st = getattr(request.app.state, "store", None)
    if st is None:
        st = store_mod.get_store()
        request.app.state.store = st
    return st


def _get_or_404(st: Any, collection: str, record_id: str, label: str) -> dict:
    rec = st.get(collection, record_id)
    if rec is None:
        raise _NotFound(f"{label} {record_id} not found")
    return _as_dict(rec)


def _keyed_items(key: str, rows: list) -> dict:
    """List payload readable by both `items` (contract default) and the collection name (web pages)."""
    out = _out(list(rows))
    return {"items": out, key: out}


def _owned_stock(st: Any, stock_id: str, supplier_id: str) -> dict:
    """A stock row that belongs to this supplier. Other suppliers' rows look like missing ones."""
    rec = st.get("stock", stock_id)
    if rec is None or rec.get("supplier_id") != supplier_id:
        raise _NotFound(f"stock {stock_id} not found")
    return _as_dict(rec)


REOFFER_LIMIT = 50  # open / no_match requests re-examined per stock import (bounded work)
REOFFER_REPORT_LIMIT = 20


def _add_offers_for_matched(st: Any, req: dict, now: datetime) -> int:
    """Offer newly in-stock suppliers to a matched request. Status is left unchanged.

    Only stock that has no offer on this request yet is added. Returns the number of new offers.
    """
    part_id = req.get("part_id")
    if not part_id:
        return 0
    factory = _as_dict(st.get("factories", req["factory_id"]) or {})
    ranked = ranking.rank_suppliers(
        (factory.get("lat"), factory.get("lng")), req.get("urgency", "planned"),
        req.get("qty_needed", 1), dispatch._candidates(st, part_id, now),
    )
    ranked = [r for r in ranked if r.get("qty_ok", True)]
    fresh = [r for r in ranked
             if st.get("offers", dispatch._offer_id(req["id"], r["supplier_id"], r["stock_item_id"])) is None]
    if not fresh:
        return 0

    def op(s):
        for r in fresh:
            doc = {
                "id": dispatch._offer_id(req["id"], r["supplier_id"], r["stock_item_id"]),
                "request_id": req["id"],
                "supplier_id": r["supplier_id"],
                "stock_item_id": r["stock_item_id"],
                "qty": min(r.get("stock_qty") or req.get("qty_needed", 1), req.get("qty_needed", 1)),
                "price_inr": None,
                "eta_hours": r.get("eta_hours"),
                "distance_km": r.get("distance_km"),
                "score": r.get("score"),
                "state": dispatch.OFFER_STATE,
            }
            s.put("offers", doc["id"], doc)

    st.transact(op)
    return len(fresh)


def _reoffer_for_new_stock(st: Any, rows: list[dict], now: datetime) -> dict:
    """Re-run matching for open, no_match or matched requests whose part just gained listings.

    open and no_match requests go through matching again and may move to matched. matched requests
    keep their status and only receive offers for stock they do not already have.
    """
    part_ids = {r["part_id"] for r in rows if r.get("part_id") and not r.get("quarantined")}
    if not part_ids:
        return {"considered": 0, "requests": []}
    parts = [_as_dict(p) for p in st.list("parts")]
    pending = [_as_dict(r) for r in st.query("requests", status=workflow.OPEN)]
    pending += [_as_dict(r) for r in st.query("requests", status=workflow.NO_MATCH)]
    pending += [_as_dict(r) for r in st.query("requests", status=workflow.MATCHED)]
    pending = pending[:REOFFER_LIMIT]
    touched: list[dict] = []
    for req in pending:
        best = _best_match(_match_parts(parts, req.get("part_query") or ""))
        if not best or best["score"] < MATCH_CONFIDENCE_THRESHOLD or best["part_id"] not in part_ids:
            continue
        try:
            if req.get("status") == workflow.MATCHED:
                added = _add_offers_for_matched(st, req, now)
                if added:
                    touched.append({"id": req["id"], "status": workflow.MATCHED, "offers_added": added})
                continue
            if req.get("status") == workflow.NO_MATCH:
                workflow.reopen_on_new_stock(st, req["id"], now)
            updated = dispatch.attach_offers(st, req["id"], now)
        except (IllegalTransition, WorkflowNotFound) as exc:
            logger.warning("reoffer skipped for %s: %s", req.get("id"), security.redact(str(exc)))
            continue
        touched.append({"id": req["id"], "status": updated.get("status")})
    return {"considered": len(pending), "requests": touched[:REOFFER_REPORT_LIMIT]}


class _NotFound(Exception):
    """Internal signal mapped to a 404 error response."""


class _Conflict(Exception):
    """Internal signal mapped to a 409 error response."""


# --------------------------------------------------------------------------- schemas

class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("*", mode="after")
    @classmethod
    def _reject_personal_identifiers(cls, value: Any, info: ValidationInfo) -> Any:
        # Phone fields are accepted on write and stored masked (see _store_phone_field).
        if info.field_name in PHONE_KEYS:
            return value
        if isinstance(value, str) and _has_pii(value):
            raise ValueError(_PII_MESSAGE)
        return value


def _store_phone_field(value: Optional[str]) -> Optional[str]:
    """Return the storable (masked) form of a phone; the full number is never persisted."""
    if value is None or value == "":
        return None
    if "*" in value:  # already masked by a client: asterisks then at most two digits
        if not re.fullmatch(r"\*+\d{0,2}", value.replace(" ", "")):
            raise _ValidationFailure("contact_phone", "contact_phone must be a phone number")
        return security.mask_phone(value)
    digits = re.sub(r"\D", "", value)
    if not 7 <= len(digits) <= 15:
        raise _ValidationFailure("contact_phone", "contact_phone must contain 7 to 15 digits")
    return security.mask_phone(digits)


class MatchIn(_Strict):
    text: str = Field(min_length=1, max_length=300)


class StockIn(_Strict):
    supplier_id: str = Field(pattern=_ID_RE)
    raw_name: str = Field(min_length=1, max_length=200)
    qty_raw: Optional[str] = Field(default=None, max_length=50)
    unit_raw: Optional[str] = Field(default=None, max_length=30)
    part_number_raw: Optional[str] = Field(default=None, max_length=60)
    spec_raw: Optional[str] = Field(default=None, max_length=200)
    source: Literal["app", "sheet", "sms", "photo"] = "app"
    observed_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None

    @field_validator("qty_raw", mode="before")
    @classmethod
    def _coerce_qty(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("qty_raw must be text or a number")
        if isinstance(value, (int, float)):
            return str(value)
        return value


class SheetImportJSON(_Strict):
    supplier_id: str = Field(pattern=_ID_RE)
    text: str = Field(min_length=1, max_length=60_000)
    source: Literal["sheet", "sms"] = "sheet"


class RequestIn(_Strict):
    factory_id: str = Field(pattern=_ID_RE)
    part_query: str = Field(min_length=1, max_length=200)
    qty_needed: int = Field(ge=1, le=MAX_QTY)
    urgency: Literal["line_down", "critical", "planned"]


class SupplierIn(_Strict):
    id: Optional[str] = Field(default=None, pattern=_ID_RE)
    name: str = Field(min_length=1, max_length=160)
    kind: Literal["factory", "dealer", "repair_shop"] = "dealer"
    cluster_id: str = Field(pattern=_ID_RE)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    contact_phone: Optional[str] = Field(default=None, max_length=40)
    verified: bool = False
    reliability_score: float = Field(default=0.5, ge=0, le=1)
    avg_dispatch_hours: float = Field(default=24.0, ge=0)


class FactoryIn(_Strict):
    id: Optional[str] = Field(default=None, pattern=_ID_RE)
    name: str = Field(min_length=1, max_length=160)
    cluster_id: str = Field(pattern=_ID_RE)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    nic_code: str = Field(pattern=r"^\d{4,6}$")
    contact_phone: Optional[str] = Field(default=None, max_length=40)
    downtime_cost_per_hour_inr: float = Field(ge=0)


class StockActionIn(_Strict):
    """Body for POST /stock/{id}/confirm (supplier portal)."""
    supplier_id: str = Field(pattern=_ID_RE)
    actor: str = Field(default="supplier", min_length=1, max_length=64)


class TransitionIn(_Strict):
    to: Literal[
        "open", "matched", "no_match", "held", "accepted", "dispatched",
        "delivered", "closed", "dispatch_failed", "cancelled",
    ]
    actor: str = Field(min_length=1, max_length=64)
    note: str = Field(default="", max_length=500)


# --------------------------------------------------------------------------- ASGI wrapper

class SpareSetuASGI:
    """Outermost ASGI layer: request IDs, rate limit, body size limit, last-resort 500.

    Attribute access falls through to the FastAPI app so callers can use
    `app.state`, `app.dependency_overrides`, etc.
    """

    def __init__(self, fastapi_app: FastAPI, limiter: Any) -> None:
        self.fastapi = fastapi_app
        self.limiter = limiter

    def __getattr__(self, name: str) -> Any:
        return getattr(self.fastapi, name)

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.fastapi(scope, receive, send)
            return

        rid = _incoming_request_id(scope) or uuid.uuid4().hex
        scope[REQUEST_ID_KEY] = rid
        started = False

        async def send_with_id(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = [h for h in message.get("headers", []) if h[0].lower() != b"x-request-id"]
                headers.append((b"x-request-id", rid.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self._guarded(scope, receive, send, send_with_id, rid)
        except Exception as exc:  # last resort; FastAPI's handler normally answers first
            logger.error(
                "request_id=%s unhandled %s: %s", rid, type(exc).__name__,
                security.redact(traceback.format_exc()),
            )
            if not started:
                await _raw_json(send, 500, _error_body("internal_error", "Internal server error."), rid)

    async def _guarded(self, scope, receive, raw_send, send, rid):
        client = scope.get("client")
        ip = client[0] if client else "unknown"
        if not self.limiter.allow(ip, time.time()):
            await _raw_json(raw_send, 429,
                            _error_body("rate_limited", "Too many requests. Slow down and retry."),
                            rid, extra=[(b"retry-after", str(RATE_LIMIT_WINDOW_SECONDS).encode())])
            return

        method = scope.get("method", "GET")
        if method in ("POST", "PUT", "PATCH"):
            limit = security.MAX_BODY_BYTES
            declared = _header(scope, b"content-length")
            if declared is not None and declared.isdigit() and int(declared) > limit:
                await _raw_json(raw_send, 413, _error_body("payload_too_large",
                                f"Request body exceeds {limit} bytes."), rid)
                return
            chunks: list[bytes] = []
            total = 0
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                body = message.get("body", b"")
                total += len(body)
                if total > limit:
                    await _raw_json(raw_send, 413, _error_body("payload_too_large",
                                    f"Request body exceeds {limit} bytes."), rid)
                    return
                chunks.append(body)
                if not message.get("more_body", False):
                    break
            payload = b"".join(chunks)
            replayed = False

            async def replay():
                nonlocal replayed
                if not replayed:
                    replayed = True
                    return {"type": "http.request", "body": payload, "more_body": False}
                return await receive()

            await self.fastapi(scope, replay, send)
            return

        await self.fastapi(scope, receive, send)


def _header(scope: dict, name: bytes) -> Optional[str]:
    for key, value in scope.get("headers", []):
        if key.lower() == name:
            return value.decode("latin-1")
    return None


def _incoming_request_id(scope: dict) -> Optional[str]:
    value = _header(scope, b"x-request-id")
    if value and _REQUEST_ID_RE.match(value):
        return value
    return None


async def _raw_json(send, status: int, body: dict, rid: str, extra: Optional[list] = None) -> None:
    payload = json.dumps(body).encode("utf-8")
    headers = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(payload)).encode()),
        (b"x-request-id", rid.encode("latin-1")),
    ] + list(extra or [])
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": payload})


# --------------------------------------------------------------------------- app factory

def _default_limiter() -> Any:
    return security.RateLimiter(max_per_minute=RATE_LIMIT_REQUESTS)


def create_app(store_obj: Any = None, limiter: Any = None) -> SpareSetuASGI:
    """Build the SpareSetu API. `store_obj` and `limiter` are injectable for tests."""
    app = FastAPI(
        title="SpareSetu API",
        version="1.0.0",
        openapi_url=f"{API_PREFIX}/openapi.json",
        docs_url=f"{API_PREFIX}/docs",
        redoc_url=None,
    )
    app.state.store = store_obj
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:8000", "http://127.0.0.1:8000",
            "http://localhost:8080", "http://127.0.0.1:8080",
        ],
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "Idempotency-Key", "X-Request-ID", CONSENT_HEADER],
        expose_headers=["X-Request-ID", "Retry-After"],
    )
    _register_handlers(app)
    _register_routes(app)
    return SpareSetuASGI(app, limiter or _default_limiter())


def _register_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        status = exc.status_code
        message = exc.detail if isinstance(exc.detail, str) else _ERROR_CODES.get(status, "error")
        return _error(status, message)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        fields: dict[str, str] = {}
        codes: set[str] = set()
        for err in exc.errors():
            if err.get("type") == "json_invalid":
                return _error(400, "Request body is not valid JSON.", code="bad_request")
            loc = [str(p) for p in err.get("loc", ()) if p not in ("body", "query", "path", "header")]
            msg = str(err.get("msg", "invalid"))
            fields.setdefault(".".join(loc) or "_", msg)
            if "personal identifiers" in msg:
                codes.add("pii_detected")
            elif err.get("type") == "extra_forbidden":
                codes.add("unknown_field")
            else:
                codes.add("validation_error")
        # Contract (docs/API.md): every field-validation failure is 400 with a `fields` map. The
        # code is the most specific one present: pii_detected, then unknown_field, then
        # validation_error. The value is never echoed.
        code = next((c for c in ("pii_detected", "unknown_field") if c in codes), "validation_error")
        return _error(400, "Request validation failed.", fields, code=code)

    @app.exception_handler(_NotFound)
    async def not_found(request: Request, exc: _NotFound):
        return _error(404, str(exc))

    @app.exception_handler(WorkflowNotFound)
    async def workflow_not_found(request: Request, exc: WorkflowNotFound):
        return _error(404, security.redact(str(exc)) or "Not found.")

    @app.exception_handler(_Conflict)
    async def conflict(request: Request, exc: _Conflict):
        return _error(409, str(exc))

    @app.exception_handler(_ValidationFailure)
    async def field_failure(request: Request, exc: _ValidationFailure):
        # Field-validation failures are 400 with the specific code the raiser set
        # (validation_error by default, pii_detected for personal identifiers).
        return _error(400, exc.message, {exc.field: exc.message}, code=exc.code)

    @app.exception_handler(IllegalTransition)
    async def illegal(request: Request, exc: IllegalTransition):
        return _error(409, security.redact(str(exc)) or "Illegal transition.", code="conflict")

    @app.exception_handler(ValueError)
    async def value_error(request: Request, exc: ValueError):
        return _error(400, security.redact(str(exc)) or "Bad request.")

    @app.exception_handler(Exception)
    async def unhandled(request: Request, exc: Exception):
        # Logged (redacted) by SpareSetuASGI; the client only sees a generic message.
        return _error(500, "Internal server error.")


# --------------------------------------------------------------------------- routes

def _register_routes(app: FastAPI) -> None:
    router = APIRouter(prefix=API_PREFIX)
    get_store = _ensure_store

    @router.get("/health")
    def health():
        return {"status": "ok", "time": _iso(_now())}

    @router.get("/clusters")
    def list_clusters(st=Depends(get_store)):
        return _items(st.list("clusters"))

    @router.get("/parts")
    def search_parts(
        q: Optional[str] = Query(default=None, max_length=200),
        limit: int = Query(default=20, ge=1, le=200),
        st=Depends(get_store),
    ):
        if q and q.strip():
            if _has_pii(q):
                raise _ValidationFailure("q", _PII_MESSAGE, code="pii_detected")
            candidates = _candidate_views(st, q.strip())
            return {"items": candidates[:limit], "query": q.strip()}
        return _items(list(st.list("parts"))[:limit])

    @router.post("/parts/match")
    def match_parts(body: MatchIn, st=Depends(get_store)):
        candidates = _candidate_views(st, body.text)
        return {
            "text": body.text,
            "normalized": matcher.normalize(body.text),
            "candidates": candidates,
        }

    @router.get("/suppliers")
    def list_suppliers(
        cluster_id: Optional[str] = Query(default=None, max_length=64),
        lat: Optional[float] = Query(default=None, ge=-90, le=90),
        lng: Optional[float] = Query(default=None, ge=-180, le=180),
        st=Depends(get_store),
    ):
        if cluster_id is not None:
            _get_or_404(st, "clusters", cluster_id, "cluster")
            rows = list(st.query("suppliers", cluster_id=cluster_id))
        else:
            rows = list(st.list("suppliers"))
        rows = [_as_dict(r) for r in rows]
        if lat is not None and lng is not None:
            for row in rows:
                if row.get("lat") is not None and row.get("lng") is not None:
                    row["distance_km"] = round(
                        ranking.haversine_km(lat, lng, float(row["lat"]), float(row["lng"])), 2)
            rows.sort(key=lambda r: (r.get("distance_km") is None, r.get("distance_km") or 0))
        return _keyed_items("suppliers", rows)

    @router.post("/suppliers", status_code=201)
    def add_supplier(body: SupplierIn, st=Depends(get_store)):
        _get_or_404(st, "clusters", body.cluster_id, "cluster")
        item = body.model_dump(exclude_none=True)
        item["id"] = body.id or f"S-{uuid.uuid4().hex[:8]}"
        if "contact_phone" in item:
            item["contact_phone"] = _store_phone_field(item["contact_phone"])
        st.put("suppliers", item)
        return _out(item)

    @router.get("/factories")
    def list_factories(
        cluster_id: Optional[str] = Query(default=None, max_length=64),
        st=Depends(get_store),
    ):
        if cluster_id is not None:
            _get_or_404(st, "clusters", cluster_id, "cluster")
            rows = list(st.query("factories", cluster_id=cluster_id))
        else:
            rows = list(st.list("factories"))
        return _keyed_items("factories", [_as_dict(r) for r in rows])

    @router.post("/factories", status_code=201)
    def add_factory(body: FactoryIn, st=Depends(get_store)):
        _get_or_404(st, "clusters", body.cluster_id, "cluster")
        item = body.model_dump(exclude_none=True)
        item["id"] = body.id or f"F-{uuid.uuid4().hex[:8]}"
        if "contact_phone" in item:
            item["contact_phone"] = _store_phone_field(item["contact_phone"])
        st.put("factories", item)
        return _out(item)

    @router.get("/stock")
    def list_stock(
        supplier_id: Optional[str] = Query(default=None, max_length=64),
        st=Depends(get_store),
    ):
        if not supplier_id or not re.fullmatch(_ID_RE, supplier_id):
            raise _ValidationFailure("supplier_id", "supplier_id query parameter is required")
        _get_or_404(st, "suppliers", supplier_id, "supplier")
        rows = [_as_dict(r) for r in st.query("stock", supplier_id=supplier_id)]
        rows.sort(key=lambda r: str(r.get("observed_at", "")), reverse=True)
        return _keyed_items("stock", rows)

    @router.post("/stock/{stock_id}/confirm")
    def confirm_stock(stock_id: str, body: StockActionIn, st=Depends(get_store)):
        now = _now()

        def op(tx):
            rec = _owned_stock(tx, stock_id, body.supplier_id)
            # Confirming means "still in stock": it resets the staleness clock and, if the
            # listing already expired, renews it for the standard TTL.
            rec["observed_at"] = _iso(now)
            rec["confirmed_at"] = _iso(now)
            expires = _parse_ts(rec.get("expires_at"))
            if expires is None or expires <= now:
                rec["expires_at"] = _iso(now + STOCK_TTL)
            return tx.put("stock", stock_id, rec)

        return _out(st.transact(op))

    @router.delete("/stock/{stock_id}")
    def delete_stock(
        stock_id: str,
        supplier_id: Optional[str] = Query(default=None, max_length=64),
        st=Depends(get_store),
    ):
        if not supplier_id or not re.fullmatch(_ID_RE, supplier_id):
            raise _ValidationFailure("supplier_id", "supplier_id query parameter is required")

        def op(tx):
            _owned_stock(tx, stock_id, supplier_id)
            tx.delete("stock", stock_id)

        st.transact(op)
        return {"id": stock_id, "deleted": True}

    @router.post("/stock", status_code=201)
    def add_stock(body: StockIn, st=Depends(get_store)):
        now = _now()
        observed = _parse_ts(body.observed_at) if body.observed_at else now
        if observed is None:
            raise _ValidationFailure("observed_at", "observed_at must be an ISO-8601 timestamp")
        if observed > now + MAX_FUTURE_SKEW:
            raise _ValidationFailure("observed_at", "observed_at cannot be in the future",
                                     code="invalid_dates")
        expires = _parse_ts(body.expires_at) if body.expires_at else observed + STOCK_TTL
        if expires is None or expires <= observed:
            raise _ValidationFailure("expires_at", "expires_at must be after observed_at",
                                     code="invalid_dates")
        _get_or_404(st, "suppliers", body.supplier_id, "supplier")

        probe = " ".join(p for p in (body.raw_name, body.part_number_raw) if p)
        best = _best_match(_match(st, probe))
        part_id = best["part_id"] if best and best["score"] >= MATCH_CONFIDENCE_THRESHOLD else None
        item = {
            "id": f"ST-{uuid.uuid4().hex[:12]}",
            "supplier_id": body.supplier_id,
            "raw_name": body.raw_name,
            "part_id": part_id,
            "part_number_raw": body.part_number_raw,
            "spec_raw": body.spec_raw,
            "qty": _parse_qty(body.qty_raw),
            "qty_raw": body.qty_raw,
            "unit_raw": body.unit_raw,
            "source": body.source,
            "observed_at": _iso(observed),
            "expires_at": _iso(expires),
            "confidence": round(best["score"], 4) if best else 0.0,
        }
        st.put("stock", item)
        return _out(item)

    @router.post("/stock/import", status_code=200)
    async def import_stock(request: Request, supplier_id: Optional[str] = Query(default=None,
                           max_length=64),
                           x_consent: Optional[str] = Header(default=None, alias=CONSENT_HEADER),
                           st=Depends(get_store)):
        if not _has_consent(x_consent):
            return _error(400, _CONSENT_MESSAGE, {CONSENT_HEADER: "required"}, code="consent_required")
        content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
        if content_type == "application/json":
            try:
                data = await request.json()
            except ValueError:
                return _error(400, "Request body is not valid JSON.")
            try:
                payload = SheetImportJSON.model_validate(data)
            except PydanticValidationError as exc:
                raise RequestValidationError(exc.errors(include_url=False, include_context=False))
            text, supplier, source = payload.text, payload.supplier_id, payload.source
        elif content_type in ("", "text/csv", "text/plain"):
            if not supplier_id or not re.fullmatch(_ID_RE, supplier_id):
                raise _ValidationFailure("supplier_id", "supplier_id query parameter is required")
            try:
                text = (await request.body()).decode("utf-8")
            except UnicodeDecodeError:
                return _error(400, "Sheet must be UTF-8 encoded.")
            supplier, source = supplier_id, "sheet"
        else:
            return _error(400, f"Unsupported content type '{content_type}'. Use text/csv, text/plain or application/json.")

        if not text.strip():
            raise _ValidationFailure("text", "sheet is empty")
        supplier_doc = _get_or_404(st, "suppliers", supplier, "supplier")
        # Counterfeit-flagged or quarantined suppliers are stored but never offered (contract section 7).
        quarantined = bool(supplier_doc.get("counterfeit_flagged") or supplier_doc.get("quarantined"))
        try:
            result = ingest.ingest_stock_sheet(text, supplier, source)
        except ValueError as exc:
            return _error(400, security.redact(str(exc)) or "Sheet could not be parsed.")

        parts = [_as_dict(p) for p in st.list("parts")]
        rows = []
        for row in result.get("rows", []):
            row = dict(row)
            if not row.get("part_id"):
                best = _best_match(_match_parts(parts, row.get("raw_name") or ""))
                if best and best["score"] >= MATCH_CONFIDENCE_THRESHOLD:
                    row["part_id"] = best["part_id"]
            if quarantined:
                row["quarantined"] = True
                row["status"] = "quarantine"
            rows.append(row)

        def persist(tx):
            for row in rows:
                tx.put("stock", row)  # ingest assigns a stable id per supplier+name
            return len(rows)

        stored = st.transact(persist)
        reoffer = _reoffer_for_new_stock(st, rows, _now()) if not quarantined else {"considered": 0, "requests": []}
        rejected = result.get("rejected", [])
        return _out({
            "supplier_id": supplier,
            "source": source,
            "stored": stored,
            "quarantined": quarantined,
            "rows": rows[:200],
            "rows_total": len(rows),
            "reoffer": reoffer,
            "report": result.get("report", {}),
            "rejected": rejected[:50],
            "rejected_total": len(rejected),
        })

    @router.get("/requests")
    def list_requests(
        factory_id: Optional[str] = Query(default=None, max_length=64),
        supplier_id: Optional[str] = Query(default=None, max_length=64),
        status: Optional[Literal[
            "open", "matched", "no_match", "held", "accepted", "dispatched",
            "delivered", "closed", "dispatch_failed", "cancelled"]] = Query(default=None),
        st=Depends(get_store),
    ):
        workflow.expire_holds(st, now=_now())
        filters = {}
        if factory_id:
            filters["factory_id"] = factory_id
        if status:
            filters["status"] = status
        if supplier_id:
            # Supplier queue: requests that have an offer to this supplier. Only that supplier's
            # offers are embedded, so one supplier never sees another's offers.
            if not re.fullmatch(_ID_RE, supplier_id):
                raise _ValidationFailure("supplier_id", "supplier_id must look like S-001")
            _get_or_404(st, "suppliers", supplier_id, "supplier")
            offers = [_as_dict(o) for o in st.query("offers", supplier_id=supplier_id)]
            by_request: dict[str, list[dict]] = {}
            for offer in offers:
                by_request.setdefault(offer.get("request_id"), []).append(offer)
            rows = []
            for rid, mine in by_request.items():
                req = st.get("requests", rid) if rid else None
                if req is None or (factory_id and req.get("factory_id") != factory_id):
                    continue
                if status and req.get("status") != status:
                    continue
                req = _as_dict(req)
                req["offers"] = mine
                rows.append(req)
        else:
            rows = list(st.query("requests", **filters)) if filters else list(st.list("requests"))
            rows = [_as_dict(r) for r in rows]
        rows.sort(key=lambda r: str(r.get("created_at", "")), reverse=True)
        return _keyed_items("requests", rows)

    @router.post("/requests", status_code=201)
    def create_request(
        body: RequestIn,
        idempotency_key: Optional[str] = Header(default=None, alias="Idempotency-Key"),
        x_consent: Optional[str] = Header(default=None, alias=CONSENT_HEADER),
        st=Depends(get_store),
    ):
        if not _has_consent(x_consent):
            return _error(400, _CONSENT_MESSAGE, {CONSENT_HEADER: "required"}, code="consent_required")
        if not idempotency_key:
            return _error(400, "Idempotency-Key header is required.",
                          {"Idempotency-Key": "required"}, code="missing_idempotency_key")
        if not _IDEM_RE.match(idempotency_key):
            return _error(400, "Idempotency-Key must be 8-128 chars: letters, digits, . _ : -.",
                          {"Idempotency-Key": "invalid format"}, code="validation_error")
        _get_or_404(st, "factories", body.factory_id, "factory")

        payload = body.model_dump()
        for existing in st.query("requests", idempotency_key=idempotency_key):
            existing = _as_dict(existing)
            same = all(existing.get(k) == v for k, v in payload.items())
            if not same:
                return _error(409, "Idempotency-Key was already used for a different request.",
                              code="idempotency_conflict")
            return JSONResponse(status_code=200, content=_out(existing))

        try:
            created = workflow.create_request(
                st,
                factory_id=body.factory_id,
                part_query=body.part_query,
                qty_needed=body.qty_needed,
                urgency=body.urgency,
                idempotency_key=idempotency_key,
                now=_now(),
            )
        except IllegalTransition as exc:
            return _error(409, security.redact(str(exc)), code="conflict")
        try:
            created = dispatch.attach_offers(st, created["id"], _now())
        except (IllegalTransition, workflow.NotFound) as exc:
            logging.getLogger("sparesetu").warning("attach_offers skipped: %s", security.redact(str(exc)))
        return _out(created)

    @router.get("/requests/{request_id}")
    def get_request(request_id: str, st=Depends(get_store)):
        workflow.expire_holds(st, now=_now())
        rec = _get_or_404(st, "requests", request_id, "request")
        rec["offers"] = [_as_dict(o) for o in st.query("offers", request_id=request_id)]
        return _out(rec)

    @router.post("/requests/{request_id}/transition")
    def transition_request(request_id: str, body: TransitionIn, st=Depends(get_store)):
        current = _get_or_404(st, "requests", request_id, "request")
        if current.get("status") == workflow.DISPATCH_FAILED and body.to == workflow.MATCHED:
            # EC-071: a failed dispatch must exclude the failed supplier from the next offer.
            # The generic transition would move to matched without recording the exclusion.
            updated = workflow.reassign_on_dispatch_failure(st, request_id, _now())
        else:
            updated = workflow.transition(st, request_id, to=body.to, actor=body.actor,
                                          note=body.note, now=_now())
        return _out(updated)

    @router.get("/metrics/ops")
    def ops_metrics(st=Depends(get_store)):
        return _ops_metrics(st)

    @router.get("/metrics/quality")
    def quality_metrics(st=Depends(get_store)):
        return _quality_metrics(st)

    app.include_router(router)
    from .features import (anomaly, auction, downtime_meter, forecast, mutual_aid,
                           pickup_route, substitution, telemetry, trust, voice_order)
    for _feature in (anomaly, auction, downtime_meter, forecast, mutual_aid,
                     pickup_route, substitution, telemetry, trust, voice_order):
        app.include_router(_feature.router)


class _ValidationFailure(Exception):
    """Field-level 400 raised from handler code, with a specific error code."""

    def __init__(self, field: str, message: str, code: str = "validation_error") -> None:
        super().__init__(message)
        self.field = field
        self.message = message
        self.code = code


def _match_parts(parts: list[dict], text: str) -> list[dict]:
    """Wrap matcher.match_text (returns (part, score, notes) tuples) as dicts."""
    if not text or not text.strip():
        return []
    out = []
    for part, score, notes in matcher.match_text(text, parts) or []:
        pdict = _as_dict(part) or {}
        out.append({"part": pdict, "part_id": pdict.get("id"),
                    "score": float(score or 0.0), "reasons": list(notes or [])})
    return out


def _match(st: Any, text: str) -> list[dict]:
    return _match_parts([_as_dict(p) for p in st.list("parts")], text)


def _best_match(candidates: list[dict]) -> Optional[dict]:
    views = [c for c in candidates if c.get("part_id")]
    if not views:
        return None
    best = max(views, key=lambda v: v["score"])
    return {"part_id": best["part_id"], "score": best["score"]}


def _candidate_views(st: Any, text: str) -> list[dict]:
    out = []
    for c in _match(st, text):
        out.append({
            "part_id": c["part_id"],
            "score": round(c["score"], 4),
            "part": _out(c["part"]),
            "reasons": c["reasons"],
        })
    out.sort(key=lambda v: v["score"], reverse=True)
    return out


# --------------------------------------------------------------------------- metrics

def _ops_metrics(st: Any) -> dict:
    now = _now()
    requests = [_as_dict(r) for r in st.list("requests")]
    factories = {f["id"]: _as_dict(f) for f in st.list("factories")}
    clusters = {c["id"]: _as_dict(c) for c in st.list("clusters")}
    stock = [_as_dict(s) for s in st.list("stock")]

    def new_bucket() -> dict:
        return {"requests": 0, "open": 0, "held": 0, "delivered": 0,
                "downtime_hours_avoided": 0.0, "downtime_cost_avoided_inr": 0,
                "_hours": [], "stale_listings": 0}

    by_status: dict[str, int] = {}
    buckets: dict[str, dict] = {}
    delivery_hours: list[float] = []
    matched = 0
    total_hours_avoided = 0.0
    total_cost_avoided = 0

    for req in requests:
        status = req.get("status", "open")
        by_status[status] = by_status.get(status, 0) + 1
        if req.get("part_id"):
            matched += 1
        factory = factories.get(req.get("factory_id"), {})
        cluster_id = factory.get("cluster_id") or "unknown"
        b = buckets.setdefault(cluster_id, new_bucket())
        b["requests"] += 1
        if status in OPEN_STATUSES:
            b["open"] += 1
        if status == "held":
            b["held"] += 1
        if status in DELIVERED_STATUSES:
            b["delivered"] += 1
            hours = _delivery_hours(req)
            if hours is not None:
                delivery_hours.append(hours)
                b["_hours"].append(hours)
                avoided = max(0.0, BASELINE_WAIT_HOURS - hours)
                cost = int(round(avoided * float(factory.get("downtime_cost_per_hour_inr") or 0)))
                b["downtime_hours_avoided"] += avoided
                b["downtime_cost_avoided_inr"] += cost
                total_hours_avoided += avoided
                total_cost_avoided += cost

    for s in stock:
        exp = _parse_ts(s.get("expires_at"))
        if exp is not None and exp < now:
            supplier = st.get("suppliers", s.get("supplier_id")) or {}
            cluster_id = _as_dict(supplier).get("cluster_id") or "unknown"
            buckets.setdefault(cluster_id, new_bucket())["stale_listings"] += 1

    cluster_rows = []
    for cid in sorted(set(buckets) | set(clusters)):
        b = buckets.get(cid, new_bucket())
        hours = b.pop("_hours")
        cluster_rows.append({
            "cluster_id": cid,
            "cluster_name": clusters.get(cid, {}).get("name", "Unassigned"),
            **{k: (round(v, 2) if isinstance(v, float) else v) for k, v in b.items()},
            "median_request_to_delivery_hours": round(statistics.median(hours), 2) if hours else None,
        })

    stale_total = sum(r["stale_listings"] for r in cluster_rows)
    return {
        "generated_at": _iso(now),
        "totals": {
            "requests": len(requests),
            "open": sum(by_status.get(s, 0) for s in OPEN_STATUSES),
            "held": by_status.get("held", 0),
            "in_flight": by_status.get("accepted", 0) + by_status.get("dispatched", 0),
            "delivered": sum(by_status.get(s, 0) for s in DELIVERED_STATUSES),
            "no_match": by_status.get("no_match", 0),
            "by_status": by_status,
        },
        "median_request_to_delivery_hours":
            round(statistics.median(delivery_hours), 2) if delivery_hours else None,
        "match_rate": round(matched / len(requests), 4) if requests else None,
        "stale_listings": stale_total,
        "downtime_hours_avoided": round(total_hours_avoided, 2),
        "downtime_cost_avoided_inr": total_cost_avoided,
        "baseline_wait_hours": BASELINE_WAIT_HOURS,
        "by_cluster": cluster_rows,
    }


def _delivery_hours(req: dict) -> Optional[float]:
    created = _parse_ts(req.get("created_at"))
    if created is None:
        return None
    delivered_at = None
    for entry in req.get("history") or []:
        if isinstance(entry, dict) and entry.get("to") == "delivered":
            delivered_at = _parse_ts(entry.get("at"))
            break
    if delivered_at is None:
        delivered_at = _parse_ts(req.get("updated_at"))
    if delivered_at is None:
        return None
    return max(0.0, (delivered_at - created).total_seconds() / 3600.0)


def _quality_metrics(st: Any) -> dict:
    now = _now()
    stock = [_as_dict(s) for s in st.list("stock")]
    parts = {p["id"]: _as_dict(p) for p in st.list("parts")}

    unmatched = [s["id"] for s in stock if not s.get("part_id")]

    groups: dict[tuple, list[str]] = {}
    for s in stock:
        key = (s.get("supplier_id"), matcher.normalize(s.get("raw_name") or ""),
               str(s.get("qty_raw") or "").strip().lower())
        groups.setdefault(key, []).append(s["id"])
    dup_groups = [ids for ids in groups.values() if len(ids) > 1]

    unit_conflicts = []
    for s in stock:
        part = parts.get(s.get("part_id"))
        given = _normalize_unit(s.get("unit_raw"))
        if part and given and part.get("unit") and given != part.get("unit"):
            unit_conflicts.append({"stock_id": s["id"], "unit_raw": s.get("unit_raw"),
                                   "part_unit": part.get("unit")})

    stale = []
    for s in stock:
        exp = _parse_ts(s.get("expires_at"))
        if exp is not None and exp < now:
            stale.append(s["id"])

    total = len(stock)
    return {
        "generated_at": _iso(now),
        "stock_total": total,
        "match_rate_stock": round((total - len(unmatched)) / total, 4) if total else None,
        "unmatched_stock": {"count": len(unmatched), "sample_ids": unmatched[:20]},
        "duplicates": {
            "groups": len(dup_groups),
            "extra_rows": sum(len(g) - 1 for g in dup_groups),
            "sample": [g for g in dup_groups[:10]],
        },
        "unit_conflicts": {"count": len(unit_conflicts), "sample": unit_conflicts[:20]},
        "stale_listings": {"count": len(stale), "sample_ids": stale[:20]},
    }


# Module-level ASGI app: `uvicorn backend.src.api:app` and Lambda (`from src.api import app`, Mangum).
app = create_app()
