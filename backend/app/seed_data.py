from sqlalchemy.orm import Session
from backend.app.models import User
from backend.app.auth import hash_password


def seed_database(db: Session):
    """Ensure default user accounts exist. No demo sheets or batches are seeded."""

    defaults = [
        {"username": "yuvraj",       "full_name": "Yuvraj Singh", "password": "uv@123",       "role": "admin"},
        {"username": "rohit sharma", "full_name": "Rohit Sharma", "password": "rohit@123",    "role": "supervisor"},
        {"username": "santosh",      "full_name": "Santosh",      "password": "santosh@123",  "role": "operator"},
    ]

    for d in defaults:
        if not db.query(User).filter(User.username == d["username"]).first():
            db.add(User(
                username=d["username"],
                full_name=d["full_name"],
                password_hash=hash_password(d["password"]),
                role=d["role"],
                is_active=True,
            ))

    db.commit()
