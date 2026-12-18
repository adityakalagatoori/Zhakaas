"""Request state machine: legal and illegal transitions, hold expiry, reassignment, reopen, idempotency."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from backend.src import workflow as wf
from backend.src.models import TRANSITIONS
from backend.src.workflow import IllegalTransition

T0 = datetime(2026, 12, 18, 9, 0, tzinfo=timezone.utc)
STATES = sorted(wf.ALL_STATES)


def _offer(store, oid, rid, sid, state="offered", score=0.9):
    store.put("offers", {"id": oid, "request_id": rid, "supplier_id": sid, "state": state, "score": score})


def _new_request(store, key="idem-key-0001", factory="F-001", now=T0):
    return wf.create_request(store, factory_id=factory, part_query="bearing 6205", qty_needed=2,
                             urgency="line_down", idempotency_key=key, now=now)["id"]


def drive(store, state: str, key: str = "idem-key-0001", now: datetime = T0) -> str:
    """Walk one request to `state` along legal edges only, returning its id."""
    rid = _new_request(store, key=key, now=now)
    _offer(store, f"O-{key}-a", rid, "S-001", score=0.9)
    _offer(store, f"O-{key}-b", rid, "S-002", score=0.6)
    path = {
        "open": [],
        "matched": ["matched"],
        "no_match": ["no_match"],
        "cancelled": ["cancelled"],
        "held": ["matched", "held"],
        "accepted": ["matched", "held", "accepted"],
        "dispatched": ["matched", "held", "accepted", "dispatched"],
        "dispatch_failed": ["matched", "held", "accepted", "dispatch_failed"],
        "delivered": ["matched", "held", "accepted", "dispatched", "delivered"],
        "closed": ["matched", "held", "accepted", "dispatched", "delivered", "closed"],
    }[state]
    for step in path:
        wf.transition(store, rid, to=step, actor="tester", note="", now=now)
    assert store.get("requests", rid)["status"] == state
    return rid


# --------------------------------------------------------------------- transitions

@pytest.mark.parametrize("src", STATES)
@pytest.mark.parametrize("dst", STATES)
def test_every_transition_pair(seeded_mem_store, src, dst):
    """Each (from, to) pair is legal iff models.TRANSITIONS allows it; illegal ones leave state untouched."""
    store = seeded_mem_store
    rid = drive(store, src, key=f"pair-{src}-{dst}")
    legal = dst in TRANSITIONS.get(src, frozenset())
    before = store.get("requests", rid)
    if legal:
        out = wf.transition(store, rid, to=dst, actor="tester", note="pair", now=T0)
        assert out["status"] == dst
        assert store.get("requests", rid)["history"][-1]["to"] == dst
    else:
        with pytest.raises((IllegalTransition, wf.InvalidInput)):
            wf.transition(store, rid, to=dst, actor="tester", note="pair", now=T0)
        after = store.get("requests", rid)
        assert after["status"] == before["status"]
        assert after["history"] == before["history"]


def test_terminal_states_have_no_exits():
    assert wf.allowed_next("closed") == []
    assert wf.allowed_next("cancelled") == []


def test_delivered_cannot_be_cancelled():
    assert "cancelled" not in wf.allowed_next("delivered")


def test_open_cannot_jump_to_delivered(seeded_mem_store):
    rid = drive(seeded_mem_store, "open")
    with pytest.raises(IllegalTransition):
        wf.transition(seeded_mem_store, rid, to="delivered", actor="ops", note="", now=T0)


def test_cancelled_is_terminal(seeded_mem_store):
    rid = drive(seeded_mem_store, "cancelled")
    with pytest.raises(IllegalTransition):
        wf.transition(seeded_mem_store, rid, to="matched", actor="ops", note="", now=T0)


def test_unknown_state_rejected(seeded_mem_store):
    rid = drive(seeded_mem_store, "open")
    with pytest.raises(wf.InvalidInput):
        wf.transition(seeded_mem_store, rid, to="shipped", actor="ops", note="", now=T0)


def test_transition_appends_history(seeded_mem_store):
    rid = drive(seeded_mem_store, "open")
    wf.transition(seeded_mem_store, rid, to="matched", actor="ops", note="found", now=T0)
    hist = seeded_mem_store.get("requests", rid)["history"]
    assert [(h["from"], h["to"]) for h in hist] == [(None, "open"), ("open", "matched")]
    assert hist[-1]["actor"] == "ops" and hist[-1]["note"] == "found"


def test_unknown_request_is_not_found(seeded_mem_store):
    with pytest.raises(wf.NotFound):
        wf.transition(seeded_mem_store, "R-doesnotexist", to="matched", actor="ops", note="", now=T0)


def test_actor_required(seeded_mem_store):
    rid = drive(seeded_mem_store, "open")
    with pytest.raises(wf.InvalidInput):
        wf.transition(seeded_mem_store, rid, to="matched", actor="   ", note="", now=T0)


def test_held_assigns_best_offer_and_sets_expiry(seeded_mem_store):
    rid = drive(seeded_mem_store, "matched")
    out = wf.transition(seeded_mem_store, rid, to="held", actor="ops", note="", now=T0)
    assert out["assigned_supplier_id"] == "S-001"
    assert out["hold_expires_at"] is not None


def test_hold_without_eligible_offer_is_illegal(seeded_mem_store):
    rid = _new_request(seeded_mem_store, key="no-offers-0001")
    wf.transition(seeded_mem_store, rid, to="matched", actor="ops", note="", now=T0)
    with pytest.raises(IllegalTransition):
        wf.transition(seeded_mem_store, rid, to="held", actor="ops", note="", now=T0)


# --------------------------------------------------------------------- hold expiry

def test_hold_not_expired_before_window(seeded_mem_store):
    rid = drive(seeded_mem_store, "held")
    expired = wf.expire_holds(seeded_mem_store, now=T0 + timedelta(minutes=29))
    assert expired == []
    assert seeded_mem_store.get("requests", rid)["status"] == "held"


def test_hold_expires_at_window_and_excludes_supplier(seeded_mem_store):
    rid = drive(seeded_mem_store, "held")
    expired = wf.expire_holds(seeded_mem_store, now=T0 + wf.HOLD_WINDOW)
    assert expired == [rid]
    req = seeded_mem_store.get("requests", rid)
    assert req["status"] == "matched"
    assert "S-001" in req["excluded_supplier_ids"]
    assert req["assigned_supplier_id"] is None
    assert req["hold_expires_at"] is None


def test_expired_hold_is_reoffered_to_next_supplier(seeded_mem_store):
    rid = drive(seeded_mem_store, "held")
    wf.expire_holds(seeded_mem_store, now=T0 + wf.HOLD_WINDOW + timedelta(seconds=1))
    out = wf.transition(seeded_mem_store, rid, to="held", actor="ops", note="retry", now=T0 + wf.HOLD_WINDOW)
    assert out["assigned_supplier_id"] == "S-002"


def test_expire_holds_ignores_non_held_requests(seeded_mem_store):
    drive(seeded_mem_store, "matched")
    assert wf.expire_holds(seeded_mem_store, now=T0 + timedelta(days=1)) == []


def test_expire_holds_rejects_non_datetime(seeded_mem_store):
    with pytest.raises(wf.InvalidInput):
        wf.expire_holds(seeded_mem_store, now="2026-12-18")


def test_naive_datetime_treated_as_utc(seeded_mem_store):
    naive = datetime(2026, 12, 18, 9, 0)
    rid = _new_request(seeded_mem_store, key="naive-time-0001", now=naive)
    assert seeded_mem_store.get("requests", rid)["created_at"].endswith("Z")


# --------------------------------------------------------------------- dispatch reassignment

def test_dispatch_failure_reassigns_to_other_supplier(seeded_mem_store):
    rid = drive(seeded_mem_store, "dispatch_failed")
    out = wf.reassign_on_dispatch_failure(seeded_mem_store, rid, now=T0)
    assert out["status"] == "matched"
    assert "S-001" in out["excluded_supplier_ids"]
    assert out["assigned_supplier_id"] is None
    held = wf.transition(seeded_mem_store, rid, to="held", actor="ops", note="", now=T0)
    assert held["assigned_supplier_id"] == "S-002"


def test_reassign_marks_accepted_offer_rejected(seeded_mem_store):
    rid = drive(seeded_mem_store, "dispatch_failed", key="reject-offer-01")
    wf.reassign_on_dispatch_failure(seeded_mem_store, rid, now=T0)
    states = {o["supplier_id"]: o["state"] for o in seeded_mem_store.list("offers", request_id=rid)}
    assert states["S-001"] == "rejected"


def test_reassign_requires_dispatch_failed(seeded_mem_store):
    rid = drive(seeded_mem_store, "accepted")
    with pytest.raises(IllegalTransition):
        wf.reassign_on_dispatch_failure(seeded_mem_store, rid, now=T0)


# --------------------------------------------------------------------- reopen

def test_reopen_no_match_to_open_keeps_exclusions(seeded_mem_store):
    rid = drive(seeded_mem_store, "no_match")
    out = wf.reopen_on_new_stock(seeded_mem_store, rid, now=T0)
    assert out["status"] == "open"
    assert out["excluded_supplier_ids"] == []


def test_reopen_only_from_no_match(seeded_mem_store):
    rid = drive(seeded_mem_store, "open")
    with pytest.raises(IllegalTransition):
        wf.reopen_on_new_stock(seeded_mem_store, rid, now=T0)


def test_reopen_from_delivered_rejected(seeded_mem_store):
    rid = drive(seeded_mem_store, "delivered")
    with pytest.raises(IllegalTransition):
        wf.reopen_on_new_stock(seeded_mem_store, rid, now=T0)


# --------------------------------------------------------------------- creation and idempotency

def test_create_request_is_open_and_recorded(seeded_mem_store):
    out = wf.create_request(seeded_mem_store, factory_id="F-001", part_query="bearing 6205", qty_needed=3,
                            urgency="planned", idempotency_key="create-ok-0001", now=T0)
    assert out["status"] == "open" and out["qty_needed"] == 3
    assert out["id"].startswith("R-")
    assert out["history"][0]["to"] == "open"


def test_same_idempotency_key_returns_original_request(seeded_mem_store):
    a = _new_request(seeded_mem_store, key="replay-key-0001")
    b = _new_request(seeded_mem_store, key="replay-key-0001", now=T0 + timedelta(minutes=5))
    assert a == b
    assert len(seeded_mem_store.list("requests")) == 1


def test_same_key_different_factory_is_independent(seeded_mem_store):
    a = _new_request(seeded_mem_store, key="shared-key-0001", factory="F-001")
    b = _new_request(seeded_mem_store, key="shared-key-0001", factory="F-002")
    assert a != b
    assert len(seeded_mem_store.list("requests")) == 2


def test_create_unknown_factory_is_not_found(seeded_mem_store):
    with pytest.raises(wf.NotFound):
        _new_request(seeded_mem_store, factory="F-999", key="nofactory-0001")


@pytest.mark.parametrize("qty", [0, -1, 100_001, True, "5", 2.5])
def test_create_rejects_bad_quantity(seeded_mem_store, qty):
    with pytest.raises(wf.InvalidInput):
        wf.create_request(seeded_mem_store, factory_id="F-001", part_query="bearing", qty_needed=qty,
                          urgency="line_down", idempotency_key="badqty-0001", now=T0)


def test_create_rejects_unknown_urgency(seeded_mem_store):
    with pytest.raises(wf.InvalidInput):
        wf.create_request(seeded_mem_store, factory_id="F-001", part_query="bearing", qty_needed=1,
                          urgency="whenever", idempotency_key="badurg-0001", now=T0)


@pytest.mark.parametrize("field, value", [("part_query", "   "), ("part_query", None),
                                          ("idempotency_key", ""), ("factory_id", "x" * 65)])
def test_create_rejects_blank_or_oversized_text(seeded_mem_store, field, value):
    kwargs = dict(factory_id="F-001", part_query="bearing", qty_needed=1, urgency="planned",
                  idempotency_key="blank-key-0001", now=T0)
    kwargs[field] = value
    with pytest.raises(wf.InvalidInput):
        wf.create_request(seeded_mem_store, **kwargs)


def test_create_rejects_bad_now(seeded_mem_store):
    with pytest.raises(wf.InvalidInput):
        _new_request(seeded_mem_store, now="not a time")
