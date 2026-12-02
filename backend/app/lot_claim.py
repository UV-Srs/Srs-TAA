"""One operator at a time on a sheet.

When an operator opens (scans or types the number of) a lot, the lot goes "in progress" and belongs to that
operator until they submit it. Another operator who then tries to open or work on the same lot is refused
with "already in progress". Supervisors and admins are not affected.
"""
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from backend.app.models import InspectionBatch, User

IN_PROGRESS = "OPERATOR_IN_PROGRESS"
PENDING = ("CREATED_PENDING_OPERATOR", "pending")


def holder_of(db: Session, batch: Optional[InspectionBatch], user: User) -> Optional[User]:
    """The OTHER operator currently working this lot, or None (free, or it is this user's own lot)."""
    if user.role != "operator" or batch is None:
        return None
    if batch.status != IN_PROGRESS or batch.operator_submitted_at is not None:
        return None
    if batch.prepared_by is None or batch.prepared_by == user.user_id:
        return None
    return db.query(User).filter(User.user_id == batch.prepared_by).first()


def in_progress_error(holder: User) -> HTTPException:
    name = holder.full_name or holder.username
    return HTTPException(status_code=409, detail={
        "code": "LOT_IN_PROGRESS",
        "message": f"This sheet is already in progress by {name}.",
        "operator": name,
    })


def ensure_free(db: Session, batch: Optional[InspectionBatch], user: User) -> None:
    """Refuse (HTTP 409) when another operator has this lot in progress."""
    holder = holder_of(db, batch, user)
    if holder is not None:
        raise in_progress_error(holder)


def claim(batch: InspectionBatch, user: User) -> None:
    """Call when a lot moves from pending to in progress: the operator who starts it owns it. (After a
    re-inspection the lot is pending again, so the new operator takes it over from the previous round.)"""
    if user.role == "operator":
        batch.prepared_by = user.user_id
