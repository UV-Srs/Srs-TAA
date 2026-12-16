"""
Admin / Super Admin dashboard numbers, worked out on the server.

These are the same rules the dashboard used to apply in the browser to every lot (AdminDashboard.tsx
"view"), ported one to one, so the numbers do not change. Each dashboard section has its own endpoint
(routes/dashboard_routes.py) and reads only the lots it needs: the period filters run in the database,
then the per-lot rules (bad parts, spot checks, out-of-spec readings) run on those lots only.

Times: stored as naive UTC; the dashboard's days and periods are India time (as the browser showed them).
"""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import Session

from backend.app.models import InspectionBatch, SheetTemplate, TemplateControlItem, User
from backend.app.supervisor_workspace import (
    COMPLETED, PROTO_STATUS, REVIEWABLE, current_inspector_id, get_review, is_dimension, is_operator_item,
    is_supervisor_item, iso, lot_answers, lot_items, lot_spots, reading_status_values, short_name,
)

IST = timezone(timedelta(hours=5, minutes=30))
WAIT_ALERT = timedelta(hours=4)   # "Waiting over 4 h" in Needs attention


# ── Period ──────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Period:
    """[start, end) in naive UTC; either end may be open (None)."""
    start: Optional[datetime]
    end: Optional[datetime]

    def contains(self, dt: Optional[datetime]) -> bool:
        if dt is None:
            return False
        return (self.start is None or dt >= self.start) and (self.end is None or dt < self.end)

    def sql(self, column):
        conds = []
        if self.start is not None:
            conds.append(column >= self.start)
        if self.end is not None:
            conds.append(column < self.end)
        return and_(column.isnot(None), *conds)


def _ist_midnight_utc(d: date) -> datetime:
    return datetime.combine(d, time.min, tzinfo=IST).astimezone(timezone.utc).replace(tzinfo=None)


def parse_period(date_from: Optional[str], date_to: Optional[str], now: Optional[datetime] = None) -> Period:
    """The dashboard's period: no dates = today; one date leaves the other side open (as before)."""
    today = (now or datetime.now(timezone.utc)).astimezone(IST).date()
    f = date.fromisoformat(date_from) if date_from else None
    t = date.fromisoformat(date_to) if date_to else None
    if f is None and t is None:
        f = t = today
    return Period(
        start=_ist_midnight_utc(f) if f else None,
        end=_ist_midnight_utc(t + timedelta(days=1)) if t else None,
    )


# ── One lot, as the dashboard reads it ──────────────────────────────────────────────────────────

def sup_at(b: InspectionBatch) -> Optional[datetime]:
    """When the supervisor finished (completed) or put the lot on hold (prototype sup.at)."""
    if b.status in COMPLETED:
        return b.supervisor_submitted_at
    if b.status == "ON_HOLD":
        return b.hold_at or b.supervisor_submitted_at
    return None


def sup_by(b: InspectionBatch) -> Optional[int]:
    if b.status in COMPLETED and b.supervisor_submitted_at:
        return b.checked_by
    if b.status == "ON_HOLD":
        return b.hold_by or b.checked_by
    return None


def state_ts(b: InspectionBatch, review) -> Optional[datetime]:
    """When the lot reached its current state (prototype ts)."""
    if b.status in COMPLETED:
        return b.supervisor_submitted_at
    if b.status == "ON_HOLD":
        return b.hold_at or b.supervisor_submitted_at
    if b.status in REVIEWABLE:
        return (review.reopened_at if review and review.reopened_at else None) or b.operator_submitted_at
    return None


def _num(v) -> Optional[float]:
    if v is None or v == "":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


class LotView:
    """The parts of a lot the dashboard rules need (no audit lookups, no report data)."""

    def __init__(self, db: Session, b: InspectionBatch):
        self.b = b
        self.review = get_review(db, b)
        li = lot_items(b, self.review)
        self.columns: List[str] = li["columns"]
        self.parts: List[Optional[Dict[str, Any]]] = li["parts"]
        self.dims: Dict[str, List[Optional[float]]] = li["dims"]
        self.dims_items: List[TemplateControlItem] = li["dims_items"]
        self.spot: Dict[str, Dict[str, Any]] = lot_spots(self.columns, self.review)
        self.svd: Dict[str, Dict[str, Any]] = lot_answers(self.columns, self.review)
        self.status = PROTO_STATUS.get(b.status, "registered")
        self.ts = state_ts(b, self.review)

    @property
    def qty(self) -> int:
        return self.b.lot_quantity or 0

    @property
    def name(self) -> str:
        t = self.b.template
        return self.b.product_name or (t.part_name if t else None) or self.b.lot_number

    def operator_ng(self) -> int:
        return sum(1 for p in self.parts if p and p["r"] == "NG")

    def done_parts(self) -> int:
        return sum(1 for p in self.parts if p)

    def decided(self, disp: str) -> int:
        return sum(1 for p in self.parts if p and p["r"] == "NG" and p.get("disp") == disp)

    def spot_keys(self) -> List[str]:
        return [k for k in self.spot if k.lstrip("-").isdigit()]

    def spot_ng(self) -> int:
        """Problems the supervisor found: spot checks marked NG, plus items they rejected."""
        spots = sum(1 for k in self.spot_keys() if (self.spot.get(k) or {}).get("r") == "NG")
        return spots + sum(1 for x in self.svd.values() if (x or {}).get("d") == "Rejected")

    def out_of_spec(self) -> int:
        """Readings outside min..max: the lot's dimension readings plus the supervisor's spot readings."""
        params = [(str(i.item_id), i.min_val, i.max_val) for i in self.dims_items]
        bad = 0
        for pid, lo, hi in params:
            for v in self.dims.get(pid) or []:
                if reading_status_values(lo, hi, _num(v)) == "bad":
                    bad += 1
        for sp in self.spot.values():
            readings = (sp or {}).get("dims") or {}
            for pid, lo, hi in params:
                v = _num(readings.get(pid))
                if v is not None and reading_status_values(lo, hi, v) == "bad":
                    bad += 1
        return bad


def _views(db: Session, query) -> List[LotView]:
    return [LotView(db, b) for b in query.order_by(InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc()).all()]


def _inspected(db: Session, period: Period) -> List[LotView]:
    """Lots the operator submitted in the period (prototype: l.op and inPeriod(op.at))."""
    return _views(db, db.query(InspectionBatch).filter(period.sql(InspectionBatch.operator_submitted_at)))


def _reviewed(db: Session, period: Period) -> List[LotView]:
    """Lots the supervisor completed or put on hold in the period (prototype rev)."""
    return _views(db, db.query(InspectionBatch).filter(or_(
        and_(InspectionBatch.status.in_(list(COMPLETED)), period.sql(InspectionBatch.supervisor_submitted_at)),
        and_(InspectionBatch.status == "ON_HOLD",
             period.sql(func.coalesce(InspectionBatch.hold_at, InspectionBatch.supervisor_submitted_at))),
    )))


def _status_count(db: Session, statuses: Iterable[str]) -> int:
    return db.query(func.count(InspectionBatch.batch_id)).filter(InspectionBatch.status.in_(list(statuses))).scalar() or 0


def _statuses(proto: str) -> List[str]:
    return [k for k, v in PROTO_STATUS.items() if v == proto]


# ── Sections ────────────────────────────────────────────────────────────────────────────────────

def kpis(db: Session, period: Period) -> Dict[str, Any]:
    inspected = _inspected(db, period)
    reviewed = _reviewed(db, period)
    done = [v for v in reviewed if v.status == "completed"]
    waiting = db.query(InspectionBatch).filter(InspectionBatch.status.in_(_statuses("supervisor"))).all()
    oldest = None
    if waiting:
        stamps = [state_ts(b, get_review(db, b)) for b in waiting]
        # The browser sorted by ts with a missing ts counting as 0 (the oldest).
        oldest = None if any(s is None for s in stamps) else min(stamps)
    return {
        "lots_inspected": len(inspected),
        "being_inspected": _status_count(db, _statuses("operator")),
        "part_items": sum(v.qty for v in inspected),
        "bad_parts": sum(v.operator_ng() for v in inspected),
        "lots_completed": len(done),
        "on_hold": len(reviewed) - len(done),
        "spot_checks": sum(len(v.spot_keys()) for v in reviewed),
        "waiting": len(waiting),
        "oldest_wait_ts": iso(oldest),
    }


def items_per_day(db: Session, period: Period, days: int = 10) -> List[Dict[str, Any]]:
    """Part items inspected per day (operator submit date, India time), the last `days` days with data."""
    by_day: Dict[date, Dict[str, int]] = {}
    for v in _inspected(db, period):
        d = v.b.operator_submitted_at.replace(tzinfo=timezone.utc).astimezone(IST).date()
        o = by_day.setdefault(d, {"items": 0, "bad": 0, "lots": 0})
        o["items"] += v.qty
        o["bad"] += v.operator_ng()
        o["lots"] += 1
    keys = sorted(by_day)[-days:]
    return [{"day": k.isoformat(), **by_day[k]} for k in keys]


def failed_checks(db: Session, period: Period, top: int = 5) -> List[Dict[str, Any]]:
    """The checks operators failed most often in the period."""
    counts: Dict[str, int] = {}
    for v in _inspected(db, period):
        for p in v.parts:
            if p and p["r"] == "NG":
                for n in p.get("ng") or []:
                    counts[n["id"]] = counts.get(n["id"], 0) + 1
    # Same order as the browser: by count, ties kept in first-seen order (Python's sort is stable).
    best = sorted(counts.items(), key=lambda kv: -kv[1])[:top]
    ids = [int(k) for k, _ in best if k.isdigit()]
    names = {str(i.item_id): i.control_item_name for i in
             db.query(TemplateControlItem).filter(TemplateControlItem.item_id.in_(ids)).all()} if ids else {}
    return [{"id": k, "name": names.get(k) or k, "count": n} for k, n in best]


PIPELINE = [("operator", "Inspecting"), ("supervisor", "With supervisor"), ("onhold", "On hold"), ("completed", "Completed")]


def pipeline(db: Session) -> List[Dict[str, Any]]:
    """Lots by status right now (not limited to the period)."""
    rows = dict(db.query(InspectionBatch.status, func.count(InspectionBatch.batch_id)).group_by(InspectionBatch.status).all())
    return [{"key": k, "label": label, "count": sum(rows.get(s, 0) for s in _statuses(k))} for k, label in PIPELINE]


def decisions(db: Session, period: Period) -> Dict[str, int]:
    reviewed = _reviewed(db, period)
    return {
        "approved": sum(v.decided("Approved") for v in reviewed),
        "rejected": sum(v.decided("Rejected") for v in reviewed),
        "spot_checks": sum(len(v.spot_keys()) for v in reviewed),
        "problems_found": sum(v.spot_ng() for v in reviewed),
    }


def attention(db: Session, now: Optional[datetime] = None) -> List[Dict[str, Any]]:
    """Lots that need someone now (not limited to the period), in the order the dashboard listed them:
    waiting over 4 h (oldest first), then out-of-spec readings, then reopened for correction."""
    now = now or datetime.utcnow()
    open_lots = _views(db, db.query(InspectionBatch).filter(
        InspectionBatch.status.in_(_statuses("supervisor") + _statuses("onhold"))))
    waiting = sorted((v for v in open_lots if v.status == "supervisor"), key=lambda v: v.ts or datetime.min)

    def row(v: LotView, kind: str, **extra) -> Dict[str, Any]:
        return {"id": v.b.batch_id, "code": v.b.lot_number, "name": v.name, "status": v.status,
                "kind": kind, "ts": iso(v.ts), **extra}

    out: List[Dict[str, Any]] = []
    for v in waiting:
        if v.ts is None or now - v.ts > WAIT_ALERT:
            out.append(row(v, "waiting"))
    for v in open_lots:
        n = v.out_of_spec()
        if n:
            out.append(row(v, "out_of_spec", count=n))
    for v in open_lots:
        if v.status == "supervisor" and v.review and v.review.reopen_note:
            out.append(row(v, "reopened", note=v.review.reopen_note))
    return out


def operators(db: Session, period: Period) -> List[Dict[str, Any]]:
    inspected = _inspected(db, period)
    in_progress = _views(db, db.query(InspectionBatch).filter(InspectionBatch.status.in_(_statuses("operator"))))
    current = {}
    for v in in_progress:  # first lot (oldest) each operator is inspecting now
        uid = current_inspector_id(db, v.b)
        if uid is not None and uid not in current:
            current[uid] = v
    out = []
    for u in db.query(User).filter(User.role == "operator").order_by(User.user_id).all():
        mine = [v for v in inspected if v.b.prepared_by == u.user_id]
        items = sum(v.qty for v in mine)
        bad = sum(v.operator_ng() for v in mine)
        cur = current.get(u.user_id)
        out.append({
            "id": u.user_id, "name": short_name(u.full_name), "username": u.username, "lots": len(mine), "items": items, "bad": bad,
            "rate": (bad / items * 100) if items else 0,
            "current": {"done": cur.done_parts(), "qty": cur.qty} if cur else None,
        })
    return out


def supervisors(db: Session, period: Period) -> List[Dict[str, Any]]:
    reviewed = _reviewed(db, period)
    out = []
    for u in db.query(User).filter(User.role == "supervisor").order_by(User.user_id).all():
        mine = [v for v in reviewed if sup_by(v.b) == u.user_id]
        out.append({
            "id": u.user_id, "name": short_name(u.full_name), "username": u.username, "lots": len(mine),
            "approved": sum(v.decided("Approved") for v in mine),
            "rejected": sum(v.decided("Rejected") for v in mine),
            "out_of_spec": sum(v.out_of_spec() for v in mine),
        })
    return out
