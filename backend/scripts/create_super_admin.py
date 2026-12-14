"""Create the Super Admin account (one per installation), or promote an existing account to it.

    python backend/scripts/create_super_admin.py --username <name> --full-name "<Full Name>" [--employee-id EMP-1]
    python backend/scripts/create_super_admin.py --username <existing user> --promote

The password is asked for on the terminal (not echoed). For unattended setups (Docker), set
SUPER_ADMIN_PASSWORD in the environment instead.

Docker:  docker compose exec app python backend/scripts/create_super_admin.py --username ... --full-name "..."

* Refuses to run if a Super Admin already exists (the database also enforces this, migration 0011).
* --promote turns an existing account (e.g. today's admin) into the Super Admin. Its password is kept.
* The action is written to the audit log.

Exit code 0 = done. Anything else = nothing was changed.
"""
import argparse
import getpass
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.app.audit import log_audit  # noqa: E402
from backend.app.auth import SUPER_ADMIN, hash_password  # noqa: E402
from backend.app.database import SessionLocal  # noqa: E402
from backend.app.models import User  # noqa: E402


def _password() -> str:
    pw = os.getenv("SUPER_ADMIN_PASSWORD", "")
    if pw.strip():
        return pw.strip()
    first = getpass.getpass("Password for the Super Admin: ").strip()
    if not first:
        raise SystemExit("A password is required.")
    if getpass.getpass("Repeat the password: ").strip() != first:
        raise SystemExit("The passwords do not match. Nothing was changed.")
    return first


def main() -> int:
    ap = argparse.ArgumentParser(description="Create the Super Admin account, or promote an existing account.")
    ap.add_argument("--username", required=True)
    ap.add_argument("--full-name", help="Required when creating a new account.")
    ap.add_argument("--employee-id")
    ap.add_argument("--promote", action="store_true", help="Make an existing account the Super Admin.")
    args = ap.parse_args()

    username = args.username.strip().lower()
    db = SessionLocal()
    try:
        current = db.query(User).filter(User.role == SUPER_ADMIN).first()
        if current:
            print(f"REFUSED: a Super Admin already exists ({current.username}). Nothing was changed.")
            return 1

        user = db.query(User).filter(User.username == username).first()
        if args.promote:
            if not user:
                print(f"REFUSED: no account named '{username}'.")
                return 1
            old_role = user.role
            user.role = SUPER_ADMIN
            user.is_active = True
            action, details = "SUPER_ADMIN_PROMOTED", {"username": username, "previous_role": old_role}
        else:
            if user:
                print(f"REFUSED: '{username}' already exists. Use --promote to make it the Super Admin.")
                return 1
            if not (args.full_name or "").strip():
                print("REFUSED: --full-name is required when creating a new account.")
                return 1
            employee_id = (args.employee_id or "").strip().upper() or None
            if employee_id and db.query(User).filter(User.employee_id == employee_id).first():
                print(f"REFUSED: employee ID {employee_id} is already used.")
                return 1
            user = User(username=username, employee_id=employee_id, full_name=args.full_name.strip(),
                        password_hash=hash_password(_password()), role=SUPER_ADMIN, is_active=True)
            db.add(user)
            action, details = "SUPER_ADMIN_CREATED", {"username": username}

        db.commit()
        db.refresh(user)
        log_audit(db=db, user_id=user.user_id, role=SUPER_ADMIN, action_type=action,
                  details={**details, "by": "setup command"})
        print(f"Done: {user.full_name} ({user.username}) is the Super Admin.")
        return 0
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
