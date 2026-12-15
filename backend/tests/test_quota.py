"""Daily lot quota tests (no PostgreSQL needed: they use a throw-away in-memory SQLite database).

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_quota.py -v
"""
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-quota-tests-0123456789")

# Like every API test here, these need a disposable PostgreSQL database (TAA_TEST_DATABASE_URL): importing the
# app opens a connection, so it must be pointed at the test database BEFORE anything from backend.app is imported.
_TEST_DB = os.getenv("TAA_TEST_DATABASE_URL")
if not _TEST_DB:
    import pytest as _pytest
    _pytest.skip("needs TAA_TEST_DATABASE_URL (a disposable PostgreSQL database)", allow_module_level=True)
os.environ["DATABASE_URL"] = _TEST_DB

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.app import config, quota
from backend.app.db_base import Base
from backend.app.models import AuditLog, InspectionBatch, LotQuotaUse, SheetTemplate, User

IST = timezone(timedelta(hours=5, minutes=30))
NOON = datetime(2026, 12, 2, 12, 0, tzinfo=IST)
NEXT_DAY = datetime(2026, 12, 3, 0, 5, tzinfo=IST)


@pytest.fixture()
def db(monkeypatch):
    monkeypatch.setattr(config, "LOT_SCAN_LIMIT", 2)
    monkeypatch.setattr(config, "LOT_CREATE_LIMIT", 2)
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[
        User.__table__, SheetTemplate.__table__, InspectionBatch.__table__,
        LotQuotaUse.__table__, AuditLog.__table__,
    ])
    session = sessionmaker(bind=engine)()
    session.add(SheetTemplate(sheet_id="SH-1", document_title="T", qr_code_value="QR-1", barcode_value="BC-1"))
    for name, role in [("op1", "operator"), ("op2", "operator"), ("sup1", "supervisor"), ("adm1", "admin")]:
        session.add(User(username=name, full_name=name, password_hash="x", role=role))
    for i in range(1, 6):
        session.add(InspectionBatch(sheet_id="SH-1", lot_number=f"LOT-{i}", status="CREATED_PENDING_OPERATOR", round=1))
    session.commit()
    yield session
    session.close()


def user(db, name):
    return db.query(User).filter(User.username == name).one()


def lot(db, n):
    return db.query(InspectionBatch).filter(InspectionBatch.lot_number == f"LOT-{n}").one()


def open_lot(db, who, n, now=NOON):
    u = user(db, who)
    used = quota.consume(db, u, quota.action_for(u), lot(db, n), now)
    db.commit()
    return used


def test_operator_can_open_two_lots_then_is_stopped(db):
    assert open_lot(db, "op1", 1) is True
    assert open_lot(db, "op1", 2) is True
    with pytest.raises(HTTPException) as err:
        open_lot(db, "op1", 3)
    assert err.value.status_code == 403
    d = err.value.detail
    assert d["code"] == "LOT_QUOTA_EXCEEDED" and d["used"] == 2 and d["limit"] == 2
    assert d["resets_at"].startswith("2026-12-03T00:00:00")


def test_opening_the_same_lot_again_is_free(db):
    open_lot(db, "op1", 1)
    open_lot(db, "op1", 2)
    assert open_lot(db, "op1", 1) is False          # already counted today
    assert open_lot(db, "op1", 2) is False
    assert db.query(LotQuotaUse).count() == 2


def test_each_user_has_their_own_two_slots(db):
    open_lot(db, "op1", 1)
    open_lot(db, "op1", 2)
    assert open_lot(db, "op2", 1) is True            # another operator, even on the same lot
    assert open_lot(db, "op2", 3) is True
    assert open_lot(db, "sup1", 1) is True
    assert open_lot(db, "sup1", 2) is True
    with pytest.raises(HTTPException):
        open_lot(db, "sup1", 3)


def test_slots_come_back_at_midnight_india_time(db):
    open_lot(db, "op1", 1)
    open_lot(db, "op1", 2)
    with pytest.raises(HTTPException):
        open_lot(db, "op1", 3)
    late = datetime(2026, 12, 2, 23, 59, tzinfo=IST)
    with pytest.raises(HTTPException):
        open_lot(db, "op1", 3, now=late)
    assert open_lot(db, "op1", 3, now=NEXT_DAY) is True


def test_day_is_decided_in_india_time_not_utc(db):
    # 20:00 UTC on 2 Dec is already 01:30 on 3 Dec in India.
    late_utc = datetime(2026, 12, 2, 20, 0, tzinfo=timezone.utc)
    assert quota.quota_day(late_utc).isoformat() == "2026-12-03"


def test_admin_creation_limit_and_admin_opening_is_free(db):
    a = user(db, "adm1")
    assert quota.action_for(a) is None                         # opening: not limited
    assert quota.consume(db, a, quota.action_for(a), lot(db, 1), NOON) is False
    create = quota.action_for(a, creating=True)
    assert create == quota.CREATE
    assert quota.consume(db, a, create, lot(db, 1), NOON) is True
    assert quota.consume(db, a, create, lot(db, 2), NOON) is True
    with pytest.raises(HTTPException) as err:
        quota.consume(db, a, create, lot(db, 3), NOON)
    assert "create" in err.value.detail["message"]


def test_check_uses_no_slot_but_refuses_when_full(db):
    op = user(db, "op1")
    action = quota.action_for(op)
    for _ in range(5):
        quota.check(db, op, action, lot(db, 1), NOON)         # lookups cost nothing
    assert db.query(LotQuotaUse).count() == 0
    open_lot(db, "op1", 1)
    open_lot(db, "op1", 2)
    quota.check(db, op, action, lot(db, 1), NOON)             # already counted: still fine
    with pytest.raises(HTTPException):
        quota.check(db, op, action, lot(db, 3), NOON)         # a third lot is refused at the scan


def test_exceeded_is_written_to_the_audit_log(db):
    open_lot(db, "op1", 1)
    open_lot(db, "op1", 2)
    with pytest.raises(HTTPException):
        open_lot(db, "op1", 3)
    row = db.query(AuditLog).filter(AuditLog.action_type == "QUOTA_EXCEEDED").one()
    assert row.details["limit"] == 2 and row.details["lot_number"] == "LOT-3"


def test_limit_comes_from_settings(db, monkeypatch):
    monkeypatch.setattr(config, "LOT_SCAN_LIMIT", 3)
    for n in (1, 2, 3):
        assert open_lot(db, "op1", n) is True
    with pytest.raises(HTTPException):
        open_lot(db, "op1", 4)


def test_status_shows_used_and_remaining(db):
    open_lot(db, "op1", 1)
    s = quota.status(db, user(db, "op1"), NOON)
    assert (s["used"], s["limit"], s["remaining"], s["action"]) == (1, 2, 1, "SCAN")
    s = quota.status(db, user(db, "adm1"), NOON)                # the Admin no longer creates lots: no meter
    assert (s["used"], s["limit"], s["action"]) == (0, None, None)


def test_history_keeps_the_username_after_the_user_is_gone(db):
    open_lot(db, "op1", 1)
    use = db.query(LotQuotaUse).one()
    assert use.username == "op1" and use.role == "operator" and use.lot_number == "LOT-1"
