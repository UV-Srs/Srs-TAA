"""
Paged lot lists: GET /api/lots.

The lot tables load one page at a time from here instead of downloading every lot (with every part)
and paging in the browser. Filtering, search and sorting run in the database; only the rows of the
requested page are then built, with the same helpers the rest of the app uses (serialize_lot,
lot_bad_summary), so the numbers match the lot view and the reports.

Step 1 serves the Admin / Super Admin lot tables (dashboard Lots table and the Lots page).
"""
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session, aliased

from backend.app.auth import require_admin
from backend.app.database import get_db
from backend.app.models import InspectionBatch, SheetTemplate, SupervisorLotReview, User
from backend.app.supervisor_workspace import (
    COMPLETED, PROTO_STATUS, REVIEWABLE, get_review, iso, lot_bad_summary, serialize_lot,
)

router = APIRouter(prefix="/api/lots", tags=["Lots"])

# Prototype status (what the screens filter on) -> the stored statuses it covers.
STATUSES_FOR = {}
for _backend, _proto in PROTO_STATUS.items():
    STATUSES_FOR.setdefault(_proto, []).append(_backend)

MAX_PAGE_SIZE = 100


def _person_name(p) -> Optional[str]:
    return p["name"] if p else None


def _row(db: Session, b: InspectionBatch, users: dict) -> dict:
    """One table row: only what the lot tables show (no parts, readings or dimensions)."""
    lot = serialize_lot(db, b, users)
    bad = (
        {"items_checked": 0, "operator_ng": 0, "ng_count": 0}
        if b.status == "CREATED_PENDING_OPERATOR" else lot_bad_summary(b, get_review(db, b))
    )
    t = b.template
    prepared = users.get(b.prepared_by) if b.prepared_by else None
    checked = users.get(b.checked_by) if b.checked_by else None
    return {
        "id": b.batch_id,
        "code": b.lot_number,
        "name": lot["name"],
        "sheet_id": b.sheet_id,
        "part_no": t.part_no if t else None,
        "part_name": t.part_name if t else None,
        "qty": b.lot_quantity or 0,
        "status": lot["status"],            # registered | operator | supervisor | onhold | completed
        "backend_status": b.status,
        "round": b.round or 1,
        "rev": lot["rev"],
        "reopened": bool(lot["returnNote"]) and lot["status"] == "supervisor",
        # Lots page: who inspected / reviewed (or is doing it now).
        "operator": _person_name((lot["op"] or {}).get("by") if lot["op"] else lot["opBy"]),
        "supervisor": _person_name((lot["sup"] or {}).get("by") if lot["sup"] else lot["lockBy"]),
        # Dashboard table: the operator and supervisor recorded on the lot.
        "prepared_by_name": prepared.full_name if prepared else None,
        "checked_by_name": checked.full_name if checked else None,
        "prepared_by_username": prepared.username if prepared else None,
        "checked_by_username": checked.username if checked else None,
        "items_checked": bad["items_checked"],
        "operator_ng": bad["operator_ng"],
        "ng_count": bad["ng_count"],
        "ts": lot["ts"],                    # when the lot reached its current state
        "date": lot["date"],
        "op_at": (lot["op"] or {}).get("at") if lot["op"] else None,
        "sup_at": (lot["sup"] or {}).get("at") if lot["sup"] else None,
        # Lots page "Updated": the latest change to the lot, or when it was created (UTC, marked with Z).
        "updated_at": iso(b.updated_at or b.created_at),
    }


@router.get("")
def list_lots(
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=MAX_PAGE_SIZE),
    status: Optional[str] = Query(None, description="registered | operator | supervisor | onhold | completed"),
    q: Optional[str] = Query(None, max_length=100, description="Lot barcode, name, part name, operator or supervisor"),
    part: Optional[str] = Query(None, max_length=100, description="Exact part number"),
    code: Optional[str] = Query(None, max_length=100, description="Exact lot barcode (scan / Enter to open)"),
    sort: str = Query("activity", pattern="^(activity|created|updated)$"),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_admin),
):
    """One page of lots plus the totals the tables show.

    sort=updated: latest change (or creation) first, the Lots page's "Updated" column.
    sort=activity: newest state change first. sort=created: newest lot first (dashboard).
    """
    Prep = aliased(User)
    Chk = aliased(User)
    query = (
        db.query(InspectionBatch)
        .outerjoin(SheetTemplate, SheetTemplate.sheet_id == InspectionBatch.sheet_id)
        .outerjoin(Prep, Prep.user_id == InspectionBatch.prepared_by)
        .outerjoin(Chk, Chk.user_id == InspectionBatch.checked_by)
        .outerjoin(SupervisorLotReview, and_(
            SupervisorLotReview.batch_id == InspectionBatch.batch_id,
            SupervisorLotReview.round == func.coalesce(InspectionBatch.round, 1),
        ))
    )
    if status:
        query = query.filter(InspectionBatch.status.in_(STATUSES_FOR.get(status, ["__none__"])))
    if part:
        query = query.filter(SheetTemplate.part_no == part)
    if code:
        query = query.filter(func.upper(InspectionBatch.lot_number) == code.strip().upper())
    if q and q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(or_(
            InspectionBatch.lot_number.ilike(like),
            InspectionBatch.product_name.ilike(like),
            SheetTemplate.part_name.ilike(like),
            Prep.full_name.ilike(like),
            Chk.full_name.ilike(like),
        ))

    total = query.count()

    if sort == "updated":
        last = func.coalesce(InspectionBatch.updated_at, InspectionBatch.created_at)
        query = query.order_by(last.desc(), InspectionBatch.batch_id.desc())
    elif sort == "created":
        query = query.order_by(InspectionBatch.created_at.desc(), InspectionBatch.batch_id.desc())
    else:
        # Same moment the screens call "ts": when the lot reached its current state. Lots without one
        # (not scanned / being inspected) come last, oldest first, as the browser sort left them.
        ts = case(
            (InspectionBatch.status.in_(list(COMPLETED)), InspectionBatch.supervisor_submitted_at),
            (InspectionBatch.status == "ON_HOLD",
             func.coalesce(InspectionBatch.hold_at, InspectionBatch.supervisor_submitted_at)),
            (InspectionBatch.status.in_(list(REVIEWABLE)),
             func.coalesce(SupervisorLotReview.reopened_at, InspectionBatch.operator_submitted_at)),
            else_=None,
        )
        query = query.order_by(ts.desc().nulls_last(), InspectionBatch.created_at.asc(), InspectionBatch.batch_id.asc())

    batches = query.offset((page - 1) * page_size).limit(page_size).all()

    # serialize_lot looks people up by id (operator, supervisor, lock holder, last cell writer). The users
    # table is small (the team), so it is read once per request rather than per row.
    users = {u.user_id: u for u in db.query(User).all()} if batches else {}

    part_numbers = [
        p for (p,) in db.query(SheetTemplate.part_no)
        .join(InspectionBatch, InspectionBatch.sheet_id == SheetTemplate.sheet_id)
        .filter(SheetTemplate.part_no.isnot(None), SheetTemplate.part_no != "")
        .distinct().order_by(SheetTemplate.part_no).all()
    ]

    return {
        "items": [_row(db, b, users) for b in batches],
        "total": total,
        "page": page,
        "page_size": page_size,
        "total_all": db.query(func.count(InspectionBatch.batch_id)).scalar() or 0,
        "part_numbers": part_numbers,
    }
