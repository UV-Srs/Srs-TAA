"""
Admin / Super Admin tables loaded one page at a time (instead of every user, template and lot):

- GET /api/admin/team        one role's team table with each person's all-time numbers
- GET /api/admin/sheet-list  the Templates table: one row per template with its counts (no check rows)

The numbers follow the rules the pages used to apply in the browser to every lot (AdminUserManagement
"nums", TemplateList counts), worked out here only for the people / templates on the page.
"""
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, func, or_
from sqlalchemy.orm import Session

from backend.app.auth import require_admin
from backend.app.dashboard import LotView, sup_by
from backend.app.database import get_db
from backend.app.models import InspectionBatch, SheetTemplate, TemplateControlItem, User
from backend.app.supervisor_locks import lock_holder
from backend.app.supervisor_workspace import COMPLETED, current_inspector_id

router = APIRouter(prefix="/api/admin", tags=["Admin lists"])


def _user(u: User) -> dict:
    return {"user_id": u.user_id, "username": u.username, "employee_id": u.employee_id,
            "full_name": u.full_name, "role": u.role, "is_active": bool(u.is_active),
            "created_at": u.created_at.isoformat() if u.created_at else None}


@router.get("/team")
def team_page(
    role: str = Query(..., pattern="^(operator|supervisor|admin)$"),
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=1000, description="Up to 1000 for the team Excel download"),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """One page of one role's team table. Operators and supervisors come with their all-time numbers and
    what they are working on now. (The Super Admin account is not listed here.)"""
    base = db.query(User).filter(User.role == role)
    total = base.count()
    people = base.order_by(User.user_id).offset((page - 1) * page_size).limit(page_size).all()
    ids = [u.user_id for u in people]
    items = []

    if role == "operator" and ids:
        inspected = [LotView(db, b) for b in db.query(InspectionBatch).filter(
            InspectionBatch.prepared_by.in_(ids), InspectionBatch.operator_submitted_at.isnot(None)).all()]
        current = {}
        for b in db.query(InspectionBatch).filter(InspectionBatch.status == "OPERATOR_IN_PROGRESS") \
                .order_by(InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc()).all():
            uid = current_inspector_id(db, b)
            if uid in ids and uid not in current:
                current[uid] = LotView(db, b)
        for u in people:
            mine = [v for v in inspected if v.b.prepared_by == u.user_id]
            n_items = sum(v.qty for v in mine)
            bad = sum(v.operator_ng() for v in mine)
            cur = current.get(u.user_id)
            items.append({**_user(u), "stats": {
                "lots": len(mine), "items": n_items, "bad": bad, "rate": (bad / n_items * 100) if n_items else 0,
                "current": {"code": cur.b.lot_number, "done": cur.done_parts(), "qty": cur.qty} if cur else None,
            }})
    elif role == "supervisor" and ids:
        reviewed = [LotView(db, b) for b in db.query(InspectionBatch).filter(
            InspectionBatch.status.in_(list(COMPLETED) + ["ON_HOLD"])).all() if sup_by(b) in ids]
        reviewing = {}
        for b in db.query(InspectionBatch).filter(InspectionBatch.status.in_(
                ["OPERATOR_APPROVED", "OPERATOR_REJECTED", "SUPERVISOR_IN_PROGRESS", "ON_HOLD"])) \
                .order_by(InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc()).all():
            v = LotView(db, b)
            uid = lock_holder(v.review)
            if uid in ids and uid not in reviewing:
                reviewing[uid] = v
        for u in people:
            mine = [v for v in reviewed if sup_by(v.b) == u.user_id]
            items.append({**_user(u), "stats": {
                "lots": len(mine),
                "approved": sum(v.decided("Approved") for v in mine),
                "on_hold": sum(v.decided("On hold") for v in mine),
                "rejected": sum(v.decided("Rejected") for v in mine),
                "out_of_spec": sum(v.out_of_spec() for v in mine),
                "reviewing": u.user_id in reviewing,
            }})
    else:
        items = [{**_user(u), "stats": None} for u in people]

    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.get("/sheet-list")
def sheet_list(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    q: Optional[str] = Query(None, max_length=100, description="Name, part no., part name, sheet ID, customer or creator"),
    part_no: Optional[str] = Query(None, max_length=100, description="Exact part number (one template per part number)"),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """One page of the Templates table, newest first: each template's counts, not its check rows."""
    Creator = User
    query = db.query(SheetTemplate).outerjoin(Creator, Creator.user_id == SheetTemplate.created_by)
    if part_no and part_no.strip():
        query = query.filter(func.lower(func.trim(SheetTemplate.part_no)) == part_no.strip().lower())
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(or_(
            SheetTemplate.document_title.ilike(like), SheetTemplate.part_no.ilike(like),
            SheetTemplate.part_name.ilike(like), SheetTemplate.sheet_id.ilike(like),
            SheetTemplate.customer_name.ilike(like), Creator.full_name.ilike(like),
        ))
    total = query.count()
    sheets = query.order_by(SheetTemplate.created_at.desc(), SheetTemplate.sheet_id.asc()) \
        .offset((page - 1) * page_size).limit(page_size).all()
    sids = [s.sheet_id for s in sheets]

    counts = {}
    if sids:
        for sid, total_items, sup in db.query(
            TemplateControlItem.sheet_id, func.count(TemplateControlItem.item_id),
            func.sum(case((TemplateControlItem.assigned_role == "supervisor", 1), else_=0)),
        ).filter(TemplateControlItem.sheet_id.in_(sids)).group_by(TemplateControlItem.sheet_id).all():
            counts[sid] = (int(total_items or 0), int(sup or 0))
        lots = dict(db.query(InspectionBatch.sheet_id, func.count(InspectionBatch.batch_id))
                    .filter(InspectionBatch.sheet_id.in_(sids)).group_by(InspectionBatch.sheet_id).all())
        inspected = dict(db.query(InspectionBatch.sheet_id, func.count(InspectionBatch.batch_id))
                         .filter(InspectionBatch.sheet_id.in_(sids), InspectionBatch.status != "CREATED_PENDING_OPERATOR")
                         .group_by(InspectionBatch.sheet_id).all())
    else:
        lots, inspected = {}, {}

    items = []
    for s in sheets:
        n, sup = counts.get(s.sheet_id, (0, 0))
        items.append({
            "sheet_id": s.sheet_id, "document_title": s.document_title, "part_no": s.part_no,
            "part_name": s.part_name, "customer_name": s.customer_name,
            "operator_checks": n - sup, "supervisor_dimensions": sup,
            "lots": lots.get(s.sheet_id, 0), "inspected_lots": inspected.get(s.sheet_id, 0),
            "created_by_name": s.created_by_name,
            "created_at": s.created_at.isoformat() if s.created_at else None,
        })
    return {"items": items, "total": total, "page": page, "page_size": page_size}
