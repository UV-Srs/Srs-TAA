from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from backend.app import quota
from backend.app.auth import get_current_user
from backend.app.database import get_db
from backend.app.models import User

router = APIRouter(prefix="/api/quota", tags=["Daily lot quota"])


@router.get("/me")
def my_quota(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Lots the signed-in user has used today and has left (operators/supervisors: lots opened; admins: lots created)."""
    return quota.status(db, current_user)
