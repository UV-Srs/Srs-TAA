"""A new template is not usable by operators or supervisors until the admin has created a batch for it.

Through the real routes on a throw-away in-memory SQLite database.

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_batch_not_created.py -v
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-batch-not-created-0123456789")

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

from backend.app import config, models
from backend.app.auth import create_access_token, hash_password
from backend.app.database import get_db
from backend.app.db_base import Base
from backend.app.routes import batch_routes, qr_routes, quota_routes


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setattr(config, "LOT_SCAN_LIMIT", 2)
    monkeypatch.setattr(config, "LOT_CREATE_LIMIT", 2)
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)

    db = Session()
    # "NEW" is a freshly created template with no batch; "OLD" already has one.
    db.add(models.SheetTemplate(sheet_id="NEW", document_title="New sheet", qr_code_value="QR-NEW", barcode_value="BC-NEW", part_no="PN-NEW"))
    db.add(models.SheetTemplate(sheet_id="OLD", document_title="Old sheet", qr_code_value="QR-OLD", barcode_value="BC-OLD", part_no="PN-OLD"))
    for name, role in [("op1", "operator"), ("sup1", "supervisor"), ("adm1", "admin")]:
        db.add(models.User(username=name, full_name=name.title(), password_hash=hash_password("x"), role=role))
    db.add(models.InspectionBatch(sheet_id="OLD", lot_number="LOT-OLD", status="CREATED_PENDING_OPERATOR", round=1))
    db.commit()
    db.close()

    app = FastAPI()
    for module in (batch_routes, qr_routes, quota_routes):
        app.include_router(module.router)

    def _db():
        d = Session()
        try:
            yield d
        finally:
            d.close()

    app.dependency_overrides[get_db] = _db

    class Env:
        pass

    e = Env()
    e.client = TestClient(app, raise_server_exceptions=False)
    e.hdr = lambda name: {"Authorization": "Bearer " + create_access_token({"sub": name})}
    e.Session = Session
    return e


def not_created(r):
    return (r.status_code == 404 and r.json()["detail"]["code"] == "BATCH_NOT_CREATED"
            and r.json()["detail"]["message"] == "Batch not created.")


def batch_count(e, sheet):
    db = e.Session()
    n = db.query(models.InspectionBatch).filter_by(sheet_id=sheet).count()
    db.close()
    return n


@pytest.mark.parametrize("who", ["op1", "sup1"])
@pytest.mark.parametrize("code", ["PN-NEW", "pn-new", "NEW", "QR-NEW", "BC-NEW", "TAA:SHEET:NEW"])
def test_template_without_a_batch_cannot_be_opened_by_scanning_or_typing(env, who, code):
    r = env.client.get(f"/api/qr/resolve/{code}", headers=env.hdr(who))
    assert not_created(r), (code, r.status_code, r.text[:120])


@pytest.mark.parametrize("who", ["op1", "sup1"])
def test_starting_a_sheet_without_a_batch_is_refused_and_creates_nothing(env, who):
    assert not_created(env.client.post("/api/qr/templates/NEW/start", headers=env.hdr(who)))
    assert batch_count(env, "NEW") == 0


def test_refused_attempts_use_no_daily_slot(env):
    for _ in range(3):
        env.client.get("/api/qr/resolve/PN-NEW", headers=env.hdr("op1"))
        env.client.post("/api/qr/templates/NEW/start", headers=env.hdr("op1"))
    assert env.client.get("/api/quota/me", headers=env.hdr("op1")).json()["used"] == 0


def test_admin_is_not_affected(env):
    r = env.client.get("/api/qr/resolve/PN-NEW", headers=env.hdr("adm1"))
    assert r.status_code == 200 and r.json()["type"] == "TEMPLATE"          # the admin still gets the template
    r = env.client.post("/api/qr/templates/NEW/start", headers=env.hdr("adm1"))
    assert r.status_code == 200 and batch_count(env, "NEW") == 1            # and can still create its first batch


def test_once_the_admin_has_created_a_batch_it_opens_normally(env):
    assert not_created(env.client.get("/api/qr/resolve/PN-NEW", headers=env.hdr("op1")))
    env.client.post("/api/qr/templates/NEW/start", headers=env.hdr("adm1"))                   # admin creates the batch
    r = env.client.get("/api/qr/resolve/PN-NEW", headers=env.hdr("op1"))
    assert r.status_code == 200 and r.json()["type"] == "BATCH"
    r = env.client.get("/api/qr/resolve/PN-NEW", headers=env.hdr("sup1"))
    assert r.status_code == 200 and r.json()["type"] == "BATCH"


def test_a_template_that_already_has_a_batch_is_unchanged(env):
    for who in ("op1", "sup1"):
        r = env.client.get("/api/qr/resolve/PN-OLD", headers=env.hdr(who))
        assert r.status_code == 200 and r.json()["type"] == "BATCH"
    r = env.client.post("/api/qr/templates/OLD/start", headers=env.hdr("op1"))
    assert r.status_code == 200 and r.json()["batch_id"] == 1


def test_an_unknown_code_still_says_not_registered(env):
    r = env.client.get("/api/qr/resolve/NO-SUCH-CODE", headers=env.hdr("op1"))
    assert r.status_code == 404 and r.json()["detail"]["code"] == "NOT_REGISTERED"


def test_the_template_is_not_reachable_by_id_without_a_batch(env):
    assert env.client.get("/api/batches/999", headers=env.hdr("op1")).status_code == 404     # no such batch to open
