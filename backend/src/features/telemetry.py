"""Pre-Breakdown Alert (feature: telemetry).

A factory streams machine readings: vibration RMS, temperature and current per machine.
Each channel is scored against the machine's own learned baseline, two ways:

  * reference: learned once from the first ``baseline_window`` readings (median and
    scaled MAD, so a spike during warm-up cannot distort it), then frozen. A frozen
    reference is what catches slow wear: a rolling baseline would absorb the ramp;
  * rolling: z-score of the reading against the last ``roll_window`` clean readings
    (anomalous readings never enter the rolling window), which catches sudden steps.

Each z = (x - centre) / sd, with sd floored so a constant signal cannot divide by zero.
A reading is anomalous when either |z| > ``z_limit``.

Persistence rule:
  * a channel in anomaly for ``warn_run`` consecutive readings  -> machine ``warning``;
  * the same run reaching ``draft_run`` readings                -> one draft spare-part
    request, marked ``planned``, status ``draft``, ``confirmed`` false.

The draft is NEVER confirmed or ordered automatically. A human must call
``confirm_draft`` (POST /drafts/{id}/confirm). Nothing here places an order.

Mounted by the lead in api.py; this module does not edit it. Storage is in memory.
"""

from __future__ import annotations

import math
import re
import statistics
import threading
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Deque, Dict, List, Optional

from fastapi import APIRouter, Body, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .. import security

CHANNELS = ("vibration_rms", "temperature_c", "current_a")
PART_HINT = {
    "vibration_rms": "bearing",
    "temperature_c": "bearing",
    "current_a": "motor",
}
MAX_BATCH = 5000
SPARK_POINTS = 60
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$")


@dataclass(frozen=True)
class DetectorConfig:
    baseline_window: int = 30   # warm-up readings that define the frozen reference
    roll_window: int = 20       # clean readings kept for the rolling z-score
    min_roll: int = 10          # rolling window must hold this many before it is scored
    z_limit: float = 4.0        # |z| above this counts as anomalous
    warn_run: int = 3           # consecutive anomalous readings -> warning
    draft_run: int = 8          # consecutive anomalous readings -> draft request
    series_len: int = 120       # history kept per channel for sparklines
    min_rel_sd: float = 0.01    # sd floor as a fraction of |mean|
    min_abs_sd: float = 1e-6


class TelemetryError(Exception):
    """Client-side problem (bad id, unknown draft, illegal state)."""

    def __init__(self, status: int, code: str, message: str, fields: Optional[list] = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.fields = fields or []


def _iso(ts: datetime) -> str:
    return ts.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class _Machine:
    """Per-machine state. Only touched while the service lock is held."""

    def __init__(self, cfg: DetectorConfig):
        self.warmup: Dict[str, List[float]] = {c: [] for c in CHANNELS}
        self.ref: Dict[str, Optional[tuple]] = {c: None for c in CHANNELS}  # (centre, sd), frozen
        self.roll: Dict[str, Deque[float]] = {c: deque(maxlen=cfg.roll_window) for c in CHANNELS}
        self.run: Dict[str, int] = {c: 0 for c in CHANNELS}
        self.warnings_raised = 0
        self.last_z: Dict[str, float] = {c: 0.0 for c in CHANNELS}
        self.series: Dict[str, Deque[float]] = {c: deque(maxlen=cfg.series_len) for c in CHANNELS}
        self.last_ts: Optional[datetime] = None
        self.last_values: Dict[str, float] = {}
        self.readings = 0
        self.episode = 0
        self.episode_start: Optional[datetime] = None
        self.episode_draft: Optional[str] = None


class TelemetryService:
    """Pure detector plus draft registry. No FastAPI objects in here, so it is easy to test."""

    def __init__(self, cfg: Optional[DetectorConfig] = None):
        self.cfg = cfg or DetectorConfig()
        self._machines: Dict[tuple, _Machine] = {}
        self._drafts: Dict[str, Dict[str, Any]] = {}
        self._draft_keys: Dict[str, str] = {}
        self._lock = threading.Lock()

    # ------------------------------------------------------------ scoring

    @staticmethod
    def _sd_floor(sd: float, centre: float, cfg: DetectorConfig) -> float:
        return max(sd, cfg.min_rel_sd * abs(centre), cfg.min_abs_sd)

    def _ref_stats(self, warm: List[float]) -> tuple:
        """Robust reference: median centre, MAD scaled to sigma (1.4826 * MAD)."""
        centre = statistics.median(warm)
        mad = statistics.median(abs(v - centre) for v in warm)
        sd = self._sd_floor(1.4826 * mad, centre, self.cfg)
        return centre, sd

    def _score(self, m: _Machine, channel: str, x: float) -> tuple:
        """Return (z_reference, z_rolling); a component is 0.0 when it cannot be scored yet."""
        z_ref = 0.0
        ref = m.ref[channel]
        if ref is not None:
            centre, sd = ref
            z_ref = (x - centre) / sd
        z_roll = 0.0
        roll = m.roll[channel]
        if len(roll) >= self.cfg.min_roll:
            mean = statistics.fmean(roll)
            sd = self._sd_floor(statistics.pstdev(roll), mean, self.cfg)
            z_roll = (x - mean) / sd
        return z_ref, z_roll

    def _baseline_stats(self, m: _Machine) -> Dict[str, Optional[Dict[str, Any]]]:
        out: Dict[str, Optional[Dict[str, Any]]] = {}
        for c in CHANNELS:
            ref = m.ref[c]
            if ref is None:
                out[c] = None
                continue
            roll = m.roll[c]
            roll_mean = round(statistics.fmean(roll), 4) if roll else None
            out[c] = {"reference_mean": round(ref[0], 4), "reference_sd": round(ref[1], 4),
                      "rolling_mean": roll_mean}
        return out

    def ingest(self, factory_id: str, machine_id: str, ts: datetime, values: Dict[str, float]) -> str:
        """Score one reading. Returns 'accepted' or 'skipped' (out of order or duplicate)."""
        ts = ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
        with self._lock:
            key = (factory_id, machine_id)
            m = self._machines.get(key)
            if m is None:
                m = self._machines[key] = _Machine(self.cfg)
            if m.last_ts is not None and ts <= m.last_ts:
                return "skipped"
            m.last_ts = ts
            m.readings += 1
            m.last_values = {c: float(values[c]) for c in CHANNELS}

            for c in CHANNELS:
                x = float(values[c])
                m.series[c].append(x)
                if m.ref[c] is None:
                    # warm-up: learn the reference, no verdict yet
                    m.warmup[c].append(x)
                    m.roll[c].append(x)
                    m.run[c] = 0
                    m.last_z[c] = 0.0
                    if len(m.warmup[c]) >= self.cfg.baseline_window:
                        m.ref[c] = self._ref_stats(m.warmup[c])
                        m.warmup[c] = []
                    continue
                z_ref, z_roll = self._score(m, c, x)
                z = z_ref if abs(z_ref) >= abs(z_roll) else z_roll
                m.last_z[c] = round(z, 3)
                if abs(z_ref) > self.cfg.z_limit or abs(z_roll) > self.cfg.z_limit:
                    m.run[c] += 1
                else:
                    m.run[c] = 0
                    m.roll[c].append(x)

            self._update_episode(factory_id, machine_id, m, ts)
            return "accepted"

    def _update_episode(self, factory_id: str, machine_id: str, m: _Machine, ts: datetime) -> None:
        worst_run = max(m.run.values())
        if worst_run == 0:
            # back to normal: the next anomaly starts a fresh episode and a fresh draft
            m.episode_start = None
            m.episode_draft = None
            return
        if m.episode_start is None:
            m.episode += 1
            m.episode_start = ts
        if worst_run == self.cfg.warn_run:
            m.warnings_raised += 1
        if worst_run >= self.cfg.draft_run and m.episode_draft is None:
            m.episode_draft = self._open_draft(factory_id, machine_id, m, ts)

    def _open_draft(self, factory_id: str, machine_id: str, m: _Machine, ts: datetime) -> str:
        key = f"pba:{factory_id}:{machine_id}:{m.episode}"
        if key in self._draft_keys:
            return self._draft_keys[key]
        channel = self._worst_channel(m)
        draft_id = f"R-PBA-{len(self._drafts) + 1:04d}"
        now = _iso(ts)
        self._drafts[draft_id] = {
            "id": draft_id,
            "factory_id": factory_id,
            "machine_id": machine_id,
            "part_query": PART_HINT[channel],
            "part_id": None,
            "qty_needed": 1,
            "urgency": "planned",
            "status": "draft",
            "source": "pre_breakdown_alert",
            "trigger_channel": channel,
            "trigger_z": m.last_z[channel],
            "idempotency_key": key,
            "auto_created": True,
            "confirmed": False,
            "confirmed_by": None,
            "order_placed": False,
            "assigned_supplier_id": None,
            "created_at": now,
            "updated_at": now,
            "history": [{
                "at": now, "from": None, "to": "draft",
                "actor": "pre_breakdown_alert",
                "note": "Warning persisted; draft created for human confirmation",
            }],
        }
        self._draft_keys[key] = draft_id
        return draft_id

    def _worst_channel(self, m: _Machine) -> str:
        return max(CHANNELS, key=lambda c: (m.run[c], abs(m.last_z[c])))

    # ------------------------------------------------------------ views

    def _level(self, m: _Machine) -> str:
        worst = max(m.run.values())
        if worst >= self.cfg.warn_run:
            return "warning"
        if worst > 0:
            return "watch"
        return "normal"

    def _machine_view(self, factory_id: str, machine_id: str, m: _Machine) -> Dict[str, Any]:
        level = self._level(m)
        channel = self._worst_channel(m)
        draft = self._drafts.get(m.episode_draft) if m.episode_draft else None
        return {
            "factory_id": factory_id,
            "machine_id": machine_id,
            "level": level,
            "channel": channel,
            "consecutive_anomalies": max(m.run.values()),
            "run_by_channel": dict(m.run),
            "z_by_channel": dict(m.last_z),
            "last_values": dict(m.last_values),
            "baseline": self._baseline_stats(m),
            "readings": m.readings,
            "warnings_raised": m.warnings_raised,
            "since": _iso(m.episode_start) if m.episode_start else None,
            "draft_request_id": draft["id"] if draft else None,
            "draft_status": draft["status"] if draft else None,
            "series": {c: [round(v, 4) for v in list(m.series[c])[-SPARK_POINTS:]] for c in CHANNELS},
        }

    def machines_for(self, factory_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            return [
                self._machine_view(f, mid, m)
                for (f, mid), m in sorted(self._machines.items())
                if f == factory_id
            ]

    def alerts_for(self, factory_id: str) -> List[Dict[str, Any]]:
        return [v for v in self.machines_for(factory_id) if v["level"] == "warning"]

    def drafts_for(self, factory_id: str) -> List[Dict[str, Any]]:
        with self._lock:
            return [dict(d) for d in self._drafts.values() if d["factory_id"] == factory_id]

    def get_draft(self, draft_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            d = self._drafts.get(draft_id)
            return dict(d) if d else None

    def confirm_draft(self, draft_id: str, actor: str, at: Optional[datetime] = None) -> Dict[str, Any]:
        """Human confirmation. The only path from draft to open. Never called automatically."""
        actor = (actor or "").strip()
        if not actor:
            raise TelemetryError(422, "validation_error", "actor is required", [{"field": "actor"}])
        with self._lock:
            d = self._drafts.get(draft_id)
            if d is None:
                raise TelemetryError(404, "not_found", f"draft {draft_id} not found")
            if d["status"] != "draft":
                raise TelemetryError(409, "illegal_transition", f"draft is {d['status']}, not draft")
            now = _iso(at or datetime.now(timezone.utc))
            d["history"].append({"at": now, "from": "draft", "to": "open", "actor": actor,
                                 "note": "confirmed by human"})
            d.update(status="open", confirmed=True, confirmed_by=actor, updated_at=now)
            return dict(d)


# ---------------------------------------------------------------- HTTP layer

class ReadingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    factory_id: str
    machine_id: str
    timestamp: datetime
    vibration_rms: float = Field(ge=0, le=100, allow_inf_nan=False)
    temperature_c: float = Field(ge=-40, le=200, allow_inf_nan=False)
    current_a: float = Field(ge=0, le=1000, allow_inf_nan=False)

    @field_validator("factory_id", "machine_id")
    @classmethod
    def _ids(cls, v: str) -> str:
        if not _ID_RE.match(v):
            raise ValueError("must be 1-40 chars: letters, digits, '-' or '_'")
        if security.contains_personal(v):
            raise ValueError("ids must be identifiers, not personal details")
        return v


class ConfirmIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    actor: str = Field(min_length=1, max_length=80)

    @field_validator("actor")
    @classmethod
    def _mask_actor(cls, v: str) -> str:
        # The actor is a free-text label that is kept in the draft history, so phones are masked.
        return security.redact(v)


router = APIRouter(prefix="/api/v1/features/telemetry", tags=["features"])

_service = TelemetryService()


def get_service() -> TelemetryService:
    return _service


def _err(exc: TelemetryError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status,
        content={"error": {"code": exc.code, "message": exc.message, "fields": exc.fields}},
    )


def _validation_fields(exc: ValidationError, index: Optional[int] = None) -> List[Dict[str, Any]]:
    out = []
    for err in exc.errors():
        field = ".".join(str(p) for p in err["loc"])
        item: Dict[str, Any] = {"field": field, "message": err["msg"]}
        if index is not None:
            item["index"] = index
        out.append(item)
    return out


def _check_id(value: str, name: str) -> None:
    if not _ID_RE.match(value) or security.contains_personal(value):
        raise TelemetryError(422, "validation_error", f"invalid {name}",
                             [{"field": name, "message": "must be 1-40 chars: letters, digits, '-' or '_'"}])


@router.post("/readings", status_code=202)
def post_readings(payload: Any = Body(...), svc: TelemetryService = Depends(get_service)):
    if isinstance(payload, dict) and "readings" in payload:
        items = payload["readings"]
    elif isinstance(payload, list):
        items = payload
    else:
        items = [payload]
    if not isinstance(items, list) or not items:
        return _err(TelemetryError(422, "validation_error", "send one reading, a list, or {\"readings\": [...]}"))
    if len(items) > MAX_BATCH:
        return _err(TelemetryError(422, "validation_error", f"batch larger than {MAX_BATCH}"))

    parsed: List[ReadingIn] = []
    errors: List[Dict[str, Any]] = []
    for idx, raw in enumerate(items):
        try:
            parsed.append(ReadingIn.model_validate(raw))
        except ValidationError as exc:
            errors.extend(_validation_fields(exc, index=idx))
    if errors:
        # all-or-nothing: nothing is scored if any reading is invalid
        return _err(TelemetryError(422, "validation_error", "invalid telemetry reading", errors))

    accepted = skipped = 0
    touched: Dict[tuple, None] = {}
    for r in parsed:
        values = {c: getattr(r, c) for c in CHANNELS}
        if svc.ingest(r.factory_id, r.machine_id, r.timestamp, values) == "accepted":
            accepted += 1
        else:
            skipped += 1
        touched[(r.factory_id, r.machine_id)] = None

    machines = []
    for f, mid in touched:
        view = [v for v in svc.machines_for(f) if v["machine_id"] == mid]
        if view:
            machines.append({"factory_id": f, "machine_id": mid, "level": view[0]["level"],
                             "draft_request_id": view[0]["draft_request_id"]})
    return {"accepted": accepted, "skipped": skipped, "machines": machines}


@router.get("/alerts/{factory_id}")
def get_alerts(factory_id: str, svc: TelemetryService = Depends(get_service)):
    try:
        _check_id(factory_id, "factory_id")
    except TelemetryError as exc:
        return _err(exc)
    return {
        "factory_id": factory_id,
        "items": svc.alerts_for(factory_id),
        "machines": svc.machines_for(factory_id),
    }


@router.get("/drafts/{factory_id}")
def get_drafts(factory_id: str, svc: TelemetryService = Depends(get_service)):
    try:
        _check_id(factory_id, "factory_id")
    except TelemetryError as exc:
        return _err(exc)
    return {"items": svc.drafts_for(factory_id)}


@router.post("/drafts/{draft_id}/confirm")
def confirm_draft(draft_id: str, body: ConfirmIn, svc: TelemetryService = Depends(get_service)):
    try:
        return svc.confirm_draft(draft_id, body.actor)
    except TelemetryError as exc:
        return _err(exc)
