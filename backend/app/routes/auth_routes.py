from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import func, or_
from sqlalchemy.orm import Session
from backend.app import config
from backend.app.database import get_db
from backend.app.models import User, AuditLog
from backend.app.notifications import send_notification
from backend.app.schemas import UserLogin, TokenResponse, UserResponse
from backend.app.auth import verify_password, create_access_token, get_current_user, DUMMY_PASSWORD_HASH
from backend.app.audit import log_audit
from backend.app.ratelimit import client_ip, login_guard, lockout_error

router = APIRouter(prefix="/api/auth", tags=["Authentication"])

# Admins are alerted once when one username fails to sign in this many times within the window.
FAILED_LOGIN_ALERT_AFTER = config.FAILED_LOGIN_ALERT_AFTER
FAILED_LOGIN_WINDOW = timedelta(seconds=config.LOGIN_WINDOW_SECONDS)


def _record_failed_login(db: Session, username: str, known: User | None, reason: str) -> None:
    """Audit a failed sign-in (never the password) and alert admins on repeated failures."""
    username = (username or "")[:100]
    log_audit(
        db=db,
        user_id=known.user_id if known else None,
        role=known.role if known else None,
        action_type="LOGIN_FAILED",
        details={"username": username, "reason": reason},
    )
    since = datetime.utcnow() - FAILED_LOGIN_WINDOW
    recent = db.query(AuditLog).filter(
        AuditLog.action_type == "LOGIN_FAILED", AuditLog.created_at >= since
    ).order_by(AuditLog.created_at.desc()).limit(200).all()
    failures = sum(1 for r in recent if (r.details or {}).get("username") == username)
    if failures == FAILED_LOGIN_ALERT_AFTER:
        send_notification(
            db=db, roles=["admin"],
            text=f"{failures} failed sign-in attempts for '{username}' in the last "
                 f"{int(FAILED_LOGIN_WINDOW.total_seconds() // 60)} minutes.",
            kind="security", severity="critical",
        )
        db.commit()

@router.post("/login", response_model=TokenResponse)
def login(payload: UserLogin, request: Request, db: Session = Depends(get_db)):
    ip = getattr(request.state, "client_ip", None) or client_ip(request)

    # Locked out after repeated failures (per username + address, and per address): refuse before doing any work.
    wait = login_guard.locked_for(payload.username, ip)
    if wait:
        raise lockout_error(wait)

    lookup_name = payload.username.strip().lower()
    user = db.query(User).filter(
        or_(User.username == lookup_name, func.lower(User.employee_id) == lookup_name)
    ).first()
    # Always do one password check, even for an unknown user, so the response time does not reveal
    # which usernames exist.
    stored_hash = user.password_hash if user else DUMMY_PASSWORD_HASH
    # Passwords are stored trimmed, so a stray space typed at sign-in must not lock the user out.
    password_ok = (
        verify_password(payload.password, stored_hash)
        or verify_password(payload.password.strip(), stored_hash)
    )
    if not user or not password_ok:
        login_guard.failure(payload.username, ip)
        _record_failed_login(db, payload.username, user, "Wrong username or password")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password"
        )
    if not user.is_active:
        login_guard.failure(payload.username, ip)
        _record_failed_login(db, payload.username, user, "Account is deactivated")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is deactivated"
        )
    login_guard.success(payload.username, ip)

    # Record login audit event (FR-004)
    log_audit(
        db=db,
        user_id=user.user_id,
        role=user.role,
        action_type="USER_LOGIN",
        details={"username": user.username}
    )

    token = create_access_token(data={"sub": user.username, "role": user.role, "user_id": user.user_id})
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user
    }

@router.get("/me", response_model=UserResponse)
def get_me(current_user: User = Depends(get_current_user)):
    return current_user


@router.post("/logout")
def logout(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Sign-out is client-side (the token is dropped); this only records it in the audit trail."""
    log_audit(db=db, user_id=current_user.user_id, role=current_user.role, action_type="USER_LOGOUT",
              details={"username": current_user.username})
    return {"success": True}
