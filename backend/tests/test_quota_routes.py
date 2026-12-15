"""Daily lot quota through the real routes (throw-away in-memory SQLite, no PostgreSQL needed).

Checks that once a user has used their 2 lots, EVERY way of working a 3rd lot is refused (typing the lot
number, opening it, saving a reading, uploading a photo, submitting, syncing offline edits, the older
supervisor review calls), while lots they already opened keep working.

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_quota_routes.py -v
"""
import os
import sys
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-quota-route-tests-0123456789")

# Like every API test here, these need a disposable PostgreSQL database (TAA_TEST_DATABASE_URL): importing the
# app opens a connection, so it must be pointed at the test database BEFORE anything from backend.app is imported.
_TEST_DB = os.getenv("TAA_TEST_DATABASE_URL")
if not _TEST_DB:
    import pytest as _pytest
    _pytest.skip("needs TAA_TEST_DATABASE_URL (a disposable PostgreSQL database)", allow_module_level=True)
os.environ["DATABASE_URL"] = _TEST_DB

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.app import config, models, quota
from backend.app.auth import create_access_token, hash_password
from backend.app.database import get_db
from backend.app.db_base import Base
from backend.app.routes import (
    batch_routes, operator_routes, qr_routes, quota_routes, supervisor_routes, sync_routes,
)

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "LOT_SCAN_LIMIT", 2)
    monkeypatch.setattr(config, "LOT_CREATE_LIMIT", 2)
    monkeypatch.setattr(batch_routes, "UPLOAD_DIR", tmp_path)
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)

    db = Session()
    db.add(models.SheetTemplate(sheet_id="SH-1", document_title="T", qr_code_value="QR1", barcode_value="BC1", part_no="P-1"))
    for name, role in [("op1", "operator"), ("sup1", "supervisor"), ("adm1", "admin")]:
        db.add(models.User(username=name, full_name=name, password_hash=hash_password("x"), role=role))
    db.commit()
    db.add(models.TemplateControlItem(
        sheet_id="SH-1", serial_no=1, stage_name="S", control_item_name="Width", specification_content="spec",
        html_input_type="text", row_mode="STANDARD_INPUT", sample_columns=["S1"], assigned_role="operator"))
    db.commit()
    item_id = db.query(models.TemplateControlItem).first().item_id
    for i in range(1, 5):
        db.add(models.InspectionBatch(sheet_id="SH-1", lot_number=f"LOT-{i}", status="CREATED_PENDING_OPERATOR", round=1))
    db.commit()
    db.close()

    app = FastAPI()
    for module in (batch_routes, qr_routes, supervisor_routes, operator_routes, sync_routes, quota_routes):
        app.include_router(module.router)

    def _db():
        d = Session()
        try:
            yield d
        finally:
            d.close()

    app.dependency_overrides[get_db] = _db
    client = TestClient(app, raise_server_exceptions=False)

    def hdr(name):
        return {"Authorization": "Bearer " + create_access_token({"sub": name})}

    class Env:
        pass

    e = Env()
    e.client, e.hdr, e.item_id, e.Session = client, hdr, item_id, Session
    return e


def cell(e, lot, who="op1", value="Pass"):
    return e.client.patch(f"/api/batches/{lot}/cell", headers=e.hdr(who),
                          json={"item_id": e.item_id, "column_key": "S1", "cell_value": value})


def use_two_lots(e, who="op1"):
    assert e.client.post("/api/batches/1/open", headers=e.hdr(who)).status_code == 200
    assert e.client.post("/api/batches/2/open", headers=e.hdr(who)).status_code == 200


def is_quota_refusal(r):
    return r.status_code == 403 and r.json()["detail"]["code"] == "LOT_QUOTA_EXCEEDED"


def test_third_lot_refused_everywhere_for_an_operator(env):
    use_two_lots(env)
    h = env.hdr("op1")
    assert is_quota_refusal(env.client.get("/api/qr/resolve/LOT-3", headers=h))            # typed lot number
    assert is_quota_refusal(env.client.post("/api/batches/3/open", headers=h))              # open
    assert is_quota_refusal(cell(env, 3))                                                   # save a reading
    r = env.client.post("/api/batches/3/attachments", headers=h, files={"file": ("p.png", PNG, "image/png")})
    assert is_quota_refusal(r)                                                              # photo
    r = env.client.post("/api/operator/batches/3/submit", headers=h, json={"decision": "APPROVE"})
    assert is_quota_refusal(r)                                                              # submit


def test_reading_of_a_third_lot_is_not_saved(env):
    use_two_lots(env)
    cell(env, 3)
    db = env.Session()
    assert db.query(models.BatchCellResponse).filter_by(batch_id=3).count() == 0
    db.close()


def test_lots_already_opened_keep_working_at_the_limit(env):
    use_two_lots(env)
    assert cell(env, 1).status_code == 200
    assert cell(env, 2, value="Fail").status_code == 200
    assert env.client.post("/api/batches/1/open", headers=env.hdr("op1")).status_code == 200


def test_viewing_a_lot_stays_free(env):
    use_two_lots(env)
    assert env.client.get("/api/batches/3", headers=env.hdr("op1")).status_code == 200
    assert env.client.get("/api/batches", headers=env.hdr("op1")).status_code == 200


def test_saving_a_reading_on_an_unopened_lot_takes_a_slot_when_one_is_left(env):
    assert cell(env, 1).status_code == 200                       # no open step, but a slot was free
    assert env.client.get("/api/quota/me", headers=env.hdr("op1")).json()["used"] == 1
    assert cell(env, 1).status_code == 200                       # same lot again: not charged twice
    assert env.client.get("/api/quota/me", headers=env.hdr("op1")).json()["used"] == 1


def test_a_lot_opened_on_an_earlier_day_can_still_be_worked(env):
    """Offline edits or a lot carried over midnight must not be refused."""
    db = env.Session()
    op = db.query(models.User).filter_by(username="op1").one()
    yesterday = quota.quota_day() - timedelta(days=1)
    for n in (1, 2):
        db.add(models.LotQuotaUse(user_id=op.user_id, username="op1", role="operator", action="SCAN",
                                  batch_id=n, lot_number=f"LOT-{n}", quota_day=yesterday))
    db.commit()
    db.close()
    assert cell(env, 1).status_code == 200                       # yesterday's lot: free to continue
    assert env.client.get("/api/quota/me", headers=env.hdr("op1")).json()["used"] == 0
    assert cell(env, 3).status_code == 200                       # a new lot today still has its 2 slots


def test_offline_sync_skips_lots_over_the_limit_but_keeps_the_rest(env):
    use_two_lots(env)
    body = {"mutations": [
        {"client_mutation_id": "a", "batch_id": 1, "item_id": env.item_id, "column_key": "S1", "cell_value": "Pass"},
        {"client_mutation_id": "b", "batch_id": 3, "item_id": env.item_id, "column_key": "S1", "cell_value": "Pass"},
    ]}
    r = env.client.post("/api/sync/offline-queue", headers=env.hdr("op1"), json=body)
    assert r.status_code == 200
    assert r.json()["processed_mutations"] == 1 and r.json()["quota_refused_lots"] == ["LOT-3"]
    db = env.Session()
    assert db.query(models.BatchCellResponse).filter_by(batch_id=1).count() == 1
    assert db.query(models.BatchCellResponse).filter_by(batch_id=3).count() == 0
    db.close()


def test_older_supervisor_review_calls_need_a_slot(env):
    h = env.hdr("sup1")
    assert env.client.post("/api/supervisor/batches/1/review-field", headers=h,
                           json={"field_key": "f", "review": "confirm"}).status_code == 200
    assert env.client.post("/api/supervisor/batches/2/review-field", headers=h,
                           json={"field_key": "f", "review": "confirm"}).status_code == 200
    r = env.client.post("/api/supervisor/batches/3/review-field", headers=h, json={"field_key": "f", "review": "confirm"})
    assert is_quota_refusal(r)
    r = env.client.post("/api/supervisor/batches/4/review", headers=h, json={"decision": "HOLD"})
    assert is_quota_refusal(r)


def test_admin_is_not_limited_when_working_on_lots(env):
    h = env.hdr("adm1")
    for n in (1, 2, 3, 4):
        assert env.client.post(f"/api/batches/{n}/open", headers=h).status_code == 200
    assert env.client.get("/api/quota/me", headers=h).json()["action"] is None   # no lots to create, no meter


def test_each_user_has_their_own_two_lots(env):
    use_two_lots(env, "op1")
    h = env.hdr("sup1")
    assert env.client.post("/api/batches/1/open", headers=h).status_code == 200
    assert env.client.post("/api/batches/3/open", headers=h).status_code == 200
