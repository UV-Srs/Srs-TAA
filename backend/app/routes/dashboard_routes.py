"""
Admin / Super Admin dashboard: one endpoint per dashboard section, so each section loads (and
refreshes) on its own and only the numbers it shows travel. The rules live in backend/app/dashboard.py.

`from` / `to` are India-time dates (YYYY-MM-DD). No dates = today; one date leaves the other side open.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from backend.app import dashboard as dash
from backend.app.auth import require_admin
from backend.app.database import get_db
from backend.app.models import User

router = APIRouter(prefix="/api/dashboard", tags=["Dashboard"])

DATE = r"^\d{4}-\d{2}-\d{2}$"


def period(
    date_from: Optional[str] = Query(None, alias="from", pattern=DATE),
    date_to: Optional[str] = Query(None, alias="to", pattern=DATE),
) -> dash.Period:
    try:
        p = dash.parse_period(date_from, date_to)
    except ValueError:
        raise HTTPException(status_code=422, detail="Use real dates in the form YYYY-MM-DD.")
    if p.start and p.end and p.start >= p.end:
        raise HTTPException(status_code=422, detail="The From date must be on or before the To date.")
    return p


@router.get("/kpis")
def get_kpis(p: dash.Period = Depends(period), db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """The four KPI cards."""
    return dash.kpis(db, p)


@router.get("/items-per-day")
def get_items_per_day(p: dash.Period = Depends(period), db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """'Part items inspected per day': up to the last 10 days with inspections in the period."""
    return dash.items_per_day(db, p)


@router.get("/failed-checks")
def get_failed_checks(p: dash.Period = Depends(period), db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """'Most failed checks': the top 5 operator findings in the period."""
    return dash.failed_checks(db, p)


@router.get("/pipeline")
def get_pipeline(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """'Lot pipeline': lots by status right now."""
    return dash.pipeline(db)


@router.get("/decisions")
def get_decisions(p: dash.Period = Depends(period), db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """'Supervisor decisions' in the period."""
    return dash.decisions(db, p)


@router.get("/attention")
def get_attention(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
    _: User = Depends(require_admin),
):
    """'Needs attention': one page of rows plus the total."""
    rows = dash.attention(db)
    start = (page - 1) * page_size
    return {"items": rows[start:start + page_size], "total": len(rows), "page": page, "page_size": page_size}


@router.get("/operators")
def get_operators(
    limit: Optional[int] = Query(None, ge=1, le=100),
    p: dash.Period = Depends(period), db: Session = Depends(get_db), _: User = Depends(require_admin),
):
    """'Operators' card: numbers for the period, and what each operator is inspecting now."""
    rows = dash.operators(db, p)
    return rows[:limit] if limit else rows


@router.get("/supervisors")
def get_supervisors(
    limit: Optional[int] = Query(None, ge=1, le=100),
    p: dash.Period = Depends(period), db: Session = Depends(get_db), _: User = Depends(require_admin),
):
    """'Supervisors' card: numbers for the period."""
    rows = dash.supervisors(db, p)
    return rows[:limit] if limit else rows
