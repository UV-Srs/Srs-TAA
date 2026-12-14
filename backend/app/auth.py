from datetime import datetime, timedelta
from typing import Optional, List
import jwt
import bcrypt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from backend.app.config import SECRET_KEY, ALGORITHM, ACCESS_TOKEN_EXPIRE_MINUTES
from backend.app.database import get_db
from backend.app.models import User

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")

def hash_password(password: str) -> str:
    pwd_bytes = password.encode('utf-8')
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(pwd_bytes, salt).decode('utf-8')

# A real bcrypt hash of a random string, checked against when the username does not exist.
DUMMY_PASSWORD_HASH = bcrypt.hashpw(b"dummy-password-for-timing", bcrypt.gensalt()).decode("utf-8")

def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode('utf-8'), hashed_password.encode('utf-8'))
    except Exception:
        return False

def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.utcnow() + expires_delta
    else:
        expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username: str = payload.get("sub")
        if username is None:
            raise credentials_exception
    except jwt.PyJWTError:
        raise credentials_exception

    user = db.query(User).filter(User.username == username.lower()).first()
    if user is None:
        raise credentials_exception
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User account is deactivated"
        )
    return user

def require_roles(allowed_roles: List[str]):
    def role_checker(current_user: User = Depends(get_current_user)) -> User:
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Operation not permitted for role: {current_user.role}. Requires one of: {allowed_roles}"
            )
        return current_user
    return role_checker

# The Super Admin has every admin permission and, in addition, is the only role that can add, edit,
# activate / deactivate or delete user accounts. One active Super Admin per installation.
SUPER_ADMIN = "super_admin"
ADMIN_ROLES = ("super_admin", "admin")
# Roles the Super Admin can give to the accounts they manage (never another Super Admin).
MANAGED_ROLES = ("operator", "supervisor", "admin")


def is_admin_role(role: Optional[str]) -> bool:
    """True for the Admin and the Super Admin (everything an admin can see or do)."""
    return role in ADMIN_ROLES


def can_create_lots_and_templates(role: Optional[str]) -> bool:
    """Only the Admin creates and edits templates and creates lots. The Super Admin only views them."""
    return role == "admin"


require_super_admin = require_roles([SUPER_ADMIN])
require_admin = require_roles(list(ADMIN_ROLES))
# Creating / editing templates and creating lots: the Admin only (not the Super Admin).
require_template_and_lot_admin = require_roles(["admin"])
require_supervisor = require_roles(["supervisor", *ADMIN_ROLES])
require_operator = require_roles(["operator", *ADMIN_ROLES])
require_any_authenticated = require_roles([*ADMIN_ROLES, "supervisor", "operator"])
