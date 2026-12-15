"""Daily lot quota: how many different lots a user may open or create per day.

Operators and supervisors: LOT_SCAN_LIMIT lots opened per day (default 50). An operator starting a new lot
(scanning a lot barcode that has no lot yet) uses one of these slots too.
Admins: not limited. (LOT_CREATE_LIMIT / CREATE are from when the Admin created lots; kept for old records.)

A slot is used the FIRST time a user opens a given lot on a given day. Opening the same lot again that
day is free, and so is a scan that finds nothing. The day is the India-time calendar day.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from backend.app import config
from backend.app.audit import log_audit
from backend.app.models import InspectionBatch, LotQuotaUse, User

IST = timezone(timedelta(hours=5, minutes=30))
SCAN, CREATE = "SCAN", "CREATE"


def quota_day(now: Optional[datetime] = None) -> date:
    return (now or datetime.now(timezone.utc)).astimezone(IST).date()


def resets_at(now: Optional[datetime] = None) -> datetime:
    """Next India-time midnight."""
    day = quota_day(now)
    return datetime.combine(day + timedelta(days=1), datetime.min.time(), tzinfo=IST)


def action_for(user: User, creating: bool = False) -> Optional[str]:
    """Which daily limit applies to this user for this act, or None when the act is not limited."""
    # Only the Admin creates lots. The Super Admin creates none and opens lots freely: no limit applies.
    if user.role == "admin":
        return CREATE if creating else None
    if user.role in ("operator", "supervisor"):
        return SCAN
    return None


def limit_for(action: str) -> int:
    return config.LOT_CREATE_LIMIT if action == CREATE else config.LOT_SCAN_LIMIT


def _today_rows(db: Session, user: User, action: str, day: date):
    return db.query(LotQuotaUse).filter(
        LotQuotaUse.user_id == user.user_id, LotQuotaUse.action == action, LotQuotaUse.quota_day == day
    )


def _already_used(db: Session, user: User, action: str, batch_id: Optional[int], day: date) -> bool:
    if batch_id is None:
        return False
    return _today_rows(db, user, action, day).filter(LotQuotaUse.batch_id == batch_id).first() is not None


def _exceeded(db: Session, user: User, action: str, used: int, limit: int,
              batch: Optional[InspectionBatch], now: Optional[datetime] = None) -> HTTPException:
    verb = "create" if action == CREATE else "open"
    lot_number = getattr(batch, "lot_number", None)
    batch_id = getattr(batch, "batch_id", None)
    db.rollback()  # discard anything this request had started (for example a lot it was about to create)
    log_audit(
        db=db, user_id=user.user_id, role=user.role, action_type="QUOTA_EXCEEDED",
        batch_id=batch_id,
        details={"action": action, "used": used, "limit": limit, "lot_number": lot_number},
    )
    return HTTPException(status_code=403, detail={
        "code": "LOT_QUOTA_EXCEEDED",
        "message": f"You have reached your daily limit of {limit} lot{'s' if limit != 1 else ''} to {verb}. "
                   f"It resets at midnight (IST).",
        "used": used, "limit": limit, "action": action,
        "resets_at": resets_at(now).isoformat(),
    })


def check(db: Session, user: User, action: Optional[str], batch: Optional[InspectionBatch],
          now: Optional[datetime] = None) -> None:
    """Refuse (HTTP 403) if opening `batch` would go over the limit. Uses no slot. For lookups."""
    if action is None:
        return
    day = quota_day(now)
    if batch is not None and _already_used(db, user, action, batch.batch_id, day):
        return
    used = _today_rows(db, user, action, day).count()
    limit = limit_for(action)
    if used >= limit:
        raise _exceeded(db, user, action, used, limit, batch, now)


def consume(db: Session, user: User, action: Optional[str], batch: Optional[InspectionBatch],
            now: Optional[datetime] = None) -> bool:
    """Use one slot for this lot, or refuse (HTTP 403) when none are left. Returns True if a slot was used.

    The user's row is locked until the request commits, so two requests arriving together cannot both
    take the last slot. The caller commits (or its error rolls everything back).
    """
    if action is None:
        return False
    day = quota_day(now)
    db.query(User).filter(User.user_id == user.user_id).with_for_update().first()
    if batch is not None and _already_used(db, user, action, batch.batch_id, day):
        return False
    used = _today_rows(db, user, action, day).count()
    limit = limit_for(action)
    if used >= limit:
        raise _exceeded(db, user, action, used, limit, batch, now)
    db.add(LotQuotaUse(
        user_id=user.user_id, username=user.username, role=user.role, action=action,
        batch_id=getattr(batch, "batch_id", None),
        lot_number=getattr(batch, "lot_number", None), quota_day=day,
    ))
    db.flush()
    return True


def has_slot_for(db: Session, user: User, action: str, batch: Optional[InspectionBatch]) -> bool:
    """True when this user has ever used a slot on this lot (any day): they opened it legitimately, so
    carrying on with it (saving readings, photos, submitting, syncing offline edits made yesterday) is not
    charged again."""
    if batch is None or batch.batch_id is None:
        return False
    return db.query(LotQuotaUse).filter(
        LotQuotaUse.user_id == user.user_id, LotQuotaUse.action == action, LotQuotaUse.batch_id == batch.batch_id
    ).first() is not None


def ensure_can_work(db: Session, user: User, action: Optional[str], batch: Optional[InspectionBatch],
                    now: Optional[datetime] = None) -> None:
    """Gate for every write on a lot (save a reading, upload a photo, submit, decide). A lot the user has
    already opened is fine; a lot they never opened takes a slot, or is refused (HTTP 403) when none are left.
    This closes the back doors around the open step (picking a lot from a list, calling the API directly)."""
    if action is None or has_slot_for(db, user, action, batch):
        return
    consume(db, user, action, batch, now)


def try_consume(db: Session, user: User, action: Optional[str], batch: Optional[InspectionBatch],
                now: Optional[datetime] = None) -> bool:
    """Like ensure_can_work but never raises or rolls back: returns False when the lot is refused. For batch
    jobs (offline sync) that must keep the rest of their work."""
    if action is None or has_slot_for(db, user, action, batch):
        return True
    day = quota_day(now)
    db.query(User).filter(User.user_id == user.user_id).with_for_update().first()
    if _today_rows(db, user, action, day).count() >= limit_for(action):
        return False
    db.add(LotQuotaUse(
        user_id=user.user_id, username=user.username, role=user.role, action=action,
        batch_id=getattr(batch, "batch_id", None), lot_number=getattr(batch, "lot_number", None), quota_day=day,
    ))
    db.flush()
    return True


def status(db: Session, user: User, now: Optional[datetime] = None) -> dict:
    """What the screen shows: slots used and left today for the limit that applies to this user."""
    day = quota_day(now)
    action = action_for(user)
    out = {"day": day.isoformat(), "resets_at": resets_at(now).isoformat(), "action": action,
           "used": 0, "limit": None, "remaining": None}
    if action:
        used = _today_rows(db, user, action, day).count()
        limit = limit_for(action)
        out.update(used=used, limit=limit, remaining=max(limit - used, 0))
    return out
