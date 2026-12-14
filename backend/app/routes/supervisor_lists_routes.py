"""
Supervisor app lists, one page at a time (instead of downloading every lot):

- GET /api/supervisor/lots       the Lots list: filtered, searched and sorted on the server; the page's lots
                                 come back in full (workspace shape) so the screen keeps its own row rules.
- GET /api/supervisor/dashboard  the supervisor dashboard numbers.

Same roles as the rest of the supervisor API (supervisor, admin, super admin).
"""
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from backend.app.auth import require_supervisor
from backend.app.checksheet_report import TICK_NG_VALUES
from backend.app.dashboard import IST, LotView, sup_at, sup_by
from backend.app.database import get_db
from backend.app.models import (
    BatchCellResponse, InspectionBatch, SheetTemplate, SupervisorLotReview, TemplateControlItem, User,
)
from backend.app.supervisor_workspace import (
    COMPLETED, PROTO_STATUS, REVIEWABLE, _columns, build_workspace, current_inspector_id, iso, short_name,
)

router = APIRouter(prefix="/api/supervisor", tags=["Supervisor lists"])

SUPERVISOR_STATUSES = [k for k, v in PROTO_STATUS.items() if v in ("supervisor", "onhold", "completed")]
WAITING = [k for k, v in PROTO_STATUS.items() if v == "supervisor"]


def _review_join(query):
    return query.outerjoin(SupervisorLotReview, and_(
        SupervisorLotReview.batch_id == InspectionBatch.batch_id,
        SupervisorLotReview.round == func.coalesce(InspectionBatch.round, 1),
    ))


@router.get("/lots")
def supervisor_lots(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    pre: str = Query("", pattern="^(|returned|onhold|oos)$", description="Dashboard card prefilter"),
    operator_id: Optional[int] = Query(None, description="Lots this operator inspected"),
    q: Optional[str] = Query(None, max_length=100, description="Lot barcode or name"),
    code: Optional[str] = Query(None, max_length=100, description="Exact barcode, any status (scan / Enter)"),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_supervisor),
):
    """The supervisor's Lots list (prototype svRows): lots with the supervisor, on hold or completed.
    New and pending first (oldest at the top), then on hold, then completed (newest first)."""
    query = _review_join(db.query(InspectionBatch).outerjoin(
        SheetTemplate, SheetTemplate.sheet_id == InspectionBatch.sheet_id))
    if code:
        query = query.filter(func.upper(InspectionBatch.lot_number) == code.strip().upper())
    else:
        query = query.filter(InspectionBatch.status.in_(SUPERVISOR_STATUSES))
        if pre == "returned":
            query = query.filter(InspectionBatch.status.in_(WAITING),
                                 func.coalesce(SupervisorLotReview.reopen_note, "") != "")
        elif pre == "onhold":
            query = query.filter(InspectionBatch.status == "ON_HOLD")
        elif pre == "oos":
            # Out-of-spec needs the readings: checked on the lots waiting for the supervisor only.
            waiting = db.query(InspectionBatch).filter(InspectionBatch.status.in_(WAITING)).all()
            ids = [b.batch_id for b in waiting if LotView(db, b).out_of_spec()]
            query = query.filter(InspectionBatch.batch_id.in_(ids or [-1]))
        if operator_id:
            query = query.filter(InspectionBatch.prepared_by == operator_id,
                                 InspectionBatch.operator_submitted_at.isnot(None))
        if q and q.strip():
            like = f"%{q.strip()}%"
            query = query.filter(or_(InspectionBatch.lot_number.ilike(like),
                                     InspectionBatch.product_name.ilike(like),
                                     SheetTemplate.part_name.ilike(like)))

    total = query.count()
    rank = case(
        (InspectionBatch.status.in_(["OPERATOR_APPROVED", "OPERATOR_REJECTED"]), 0),   # New
        (InspectionBatch.status == "SUPERVISOR_IN_PROGRESS", 1),                       # Pending
        (InspectionBatch.status == "ON_HOLD", 2),
        else_=3,                                                                       # Completed
    )
    ts = case(
        (InspectionBatch.status.in_(list(COMPLETED)), InspectionBatch.supervisor_submitted_at),
        (InspectionBatch.status == "ON_HOLD", func.coalesce(InspectionBatch.hold_at, InspectionBatch.supervisor_submitted_at)),
        (InspectionBatch.status.in_(list(REVIEWABLE)),
         func.coalesce(SupervisorLotReview.reopened_at, InspectionBatch.operator_submitted_at)),
        else_=None,
    )
    completed_first_newest = case((rank == 3, ts), else_=None)
    open_oldest_first = case((rank < 3, ts), else_=None)
    batches = (
        query.order_by(rank.asc(), open_oldest_first.asc().nulls_first(), completed_first_newest.desc().nulls_last(),
                       InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc())
        .offset((page - 1) * page_size).limit(page_size).all()
    )
    ws = build_workspace(db, current_user, batches)
    ops = db.query(User).filter(User.role == "operator").order_by(User.user_id).all()
    return {**ws, "total": total, "page": page, "page_size": page_size,
            "operators": [{"id": u.user_id, "name": u.full_name} for u in ops]}


def _ist_today(now: Optional[datetime] = None) -> tuple:
    d = (now or datetime.now(timezone.utc)).astimezone(IST).date()
    start = datetime.combine(d, datetime.min.time(), tzinfo=IST).astimezone(timezone.utc).replace(tzinfo=None)
    return start, start + timedelta(days=1)


@router.get("/dashboard")
def supervisor_dashboard(db: Session = Depends(get_db), current_user: User = Depends(require_supervisor)):
    """The supervisor dashboard (prototype svDashboard), worked out here instead of from every lot."""
    start, end = _ist_today()
    today = lambda dt: dt is not None and start <= dt < end

    waiting = db.query(InspectionBatch).filter(InspectionBatch.status.in_(WAITING)) \
        .order_by(InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc()).all()
    waiting_views = [LotView(db, b) for b in waiting]
    stamps = [v.ts for v in waiting_views]
    oldest = None if not stamps or any(s is None for s in stamps) else min(stamps)

    # Operators now: what each active operator is inspecting, and their lots today.
    in_progress = db.query(InspectionBatch).filter(InspectionBatch.status == "OPERATOR_IN_PROGRESS") \
        .order_by(InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc()).all()
    current = {}
    for b in in_progress:
        uid = current_inspector_id(db, b)
        if uid is not None and uid not in current:
            current[uid] = LotView(db, b)
    submitted_today = [LotView(db, b) for b in db.query(InspectionBatch).filter(
        InspectionBatch.operator_submitted_at >= start, InspectionBatch.operator_submitted_at < end).all()]
    operators = []
    for u in db.query(User).filter(User.role == "operator", User.is_active.is_(True)).order_by(User.user_id).all():
        cur = current.get(u.user_id)
        tl = [v for v in submitted_today if v.b.prepared_by == u.user_id]
        operators.append({
            "id": u.user_id, "name": short_name(u.full_name),
            "current": {"code": cur.b.lot_number, "done": cur.done_parts(), "total": len(cur.parts)} if cur else None,
            "lots_today": len(tl), "items_today": sum(v.qty for v in tl), "bad_today": sum(v.operator_ng() for v in tl),
        })

    # Your work: lots I completed or put on hold; today's, and readings in them.
    mine = [b for b in db.query(InspectionBatch).filter(
        InspectionBatch.status.in_(list(COMPLETED) + ["ON_HOLD"])).all() if sup_by(b) == current_user.user_id]
    mine_today = [b for b in mine if today(sup_at(b))]
    readings = 0
    for b in mine_today:
        v = LotView(db, b)
        n = v.qty or len(v.parts)
        for it in v.dims_items:
            cols = _columns(it)
            readings += min(len(cols), n) if n else len(cols)

    # Most failed checks, all time: only lots with at least one failed cell can add to it.
    ng_lots = db.query(InspectionBatch).filter(InspectionBatch.batch_id.in_(
        db.query(BatchCellResponse.batch_id).filter(or_(
            func.lower(func.trim(BatchCellResponse.cell_value)).in_(list(TICK_NG_VALUES)),
            BatchCellResponse.is_within_spec.is_(False),
        )).distinct()
    )).order_by(InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc()).all()
    counts = {}
    for b in ng_lots:
        for p in LotView(db, b).parts:
            if p and p["r"] == "NG":
                for n in p.get("ng") or []:
                    counts[n["id"]] = counts.get(n["id"], 0) + 1
    top = sorted(counts.items(), key=lambda kv: -kv[1])[:4]
    ids = [int(k) for k, _ in top if k.isdigit()]
    names = {str(i.item_id): i.control_item_name for i in
             db.query(TemplateControlItem).filter(TemplateControlItem.item_id.in_(ids)).all()} if ids else {}

    return {
        "waiting": len(waiting),
        "oldest_wait_ts": iso(oldest),
        "on_hold": db.query(func.count(InspectionBatch.batch_id)).filter(InspectionBatch.status == "ON_HOLD").scalar() or 0,
        "reopened": sum(1 for v in waiting_views if v.review and v.review.reopen_note),
        "out_of_spec": sum(1 for v in waiting_views if v.out_of_spec()),
        "operators": operators,
        "reviewed_today": len(mine_today),
        "readings_today": readings,
        "reviewed_total": len(mine),
        "failed_checks": [{"id": k, "name": names.get(k), "count": n} for k, n in top],
    }
