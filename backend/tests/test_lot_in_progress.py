"""One operator at a time on a sheet, through the real routes (throw-away in-memory SQLite).

Once an operator has a sheet in progress, a second operator who scans, types or works on it is told it is
already in progress. Supervisors and admins are not affected.

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_lot_in_progress.py -v
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-in-progress-tests-0123456789")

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
    for name, role in [("anna", "operator"), ("ben", "operator"), ("sup1", "supervisor"), ("adm1", "admin")]:
        db.add(models.User(username=name, full_name=name.title(), password_hash=hash_password("x"), role=role))
    db.commit()
    db.add(models.TemplateControlItem(
        sheet_id="SH-1", serial_no=1, stage_name="S", control_item_name="Width", specification_content="spec",
        html_input_type="text", row_mode="STANDARD_INPUT", sample_columns=["S1"], assigned_role="operator"))
    db.commit()
    item_id = db.query(models.TemplateControlItem).first().item_id
    for i in (1, 2, 3):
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

    class Env:
        pass

    e = Env()
    e.client = TestClient(app, raise_server_exceptions=False)
    e.hdr = lambda name: {"Authorization": "Bearer " + create_access_token({"sub": name})}
    e.item_id, e.Session = item_id, Session
    return e


def in_progress(r):
    return r.status_code == 409 and r.json()["detail"]["code"] == "LOT_IN_PROGRESS"


def cell(e, lot, who, value="Pass"):
    return e.client.patch(f"/api/batches/{lot}/cell", headers=e.hdr(who),
                          json={"item_id": e.item_id, "column_key": "S1", "cell_value": value})


def start(e, lot, who="anna"):
    r = e.client.post(f"/api/batches/{lot}/open", headers=e.hdr(who))
    assert r.status_code == 200, r.text


def test_second_operator_is_told_the_sheet_is_already_in_progress(env):
    start(env, 1, "anna")
    r = env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("ben"))                 # scan or type the number
    assert in_progress(r)
    assert r.json()["detail"]["message"] == "This sheet is already in progress by Anna."
    assert in_progress(env.client.post("/api/batches/1/open", headers=env.hdr("ben")))   # open
    assert in_progress(env.client.get("/api/batches/1", headers=env.hdr("ben")))         # click it in a list
    assert in_progress(cell(env, 1, "ben"))                                              # save a reading
    r = env.client.post("/api/batches/1/attachments", headers=env.hdr("ben"), files={"file": ("p.png", PNG, "image/png")})
    assert in_progress(r)                                                                # photo
    r = env.client.post("/api/operator/batches/1/submit", headers=env.hdr("ben"), json={"decision": "APPROVE"})
    assert in_progress(r)                                                                # submit
    assert in_progress(env.client.get("/api/qr/resolve/P-1", headers=env.hdr("ben")))    # type the part number
    assert in_progress(env.client.post("/api/qr/templates/SH-1/start", headers=env.hdr("ben")))


def test_nothing_of_the_second_operator_is_saved(env):
    start(env, 1, "anna")
    cell(env, 1, "ben")
    db = env.Session()
    assert db.query(models.BatchCellResponse).count() == 0
    assert db.query(models.InspectionBatch).filter_by(batch_id=1).one().status == "OPERATOR_IN_PROGRESS"
    db.close()


def test_a_refused_attempt_does_not_use_up_a_daily_slot(env):
    start(env, 1, "anna")
    for _ in range(3):
        env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("ben"))
        env.client.post("/api/batches/1/open", headers=env.hdr("ben"))
    assert env.client.get("/api/quota/me", headers=env.hdr("ben")).json()["used"] == 0


def test_the_first_operator_keeps_working_normally(env):
    start(env, 1, "anna")
    assert env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("anna")).status_code == 200
    assert env.client.post("/api/batches/1/open", headers=env.hdr("anna")).status_code == 200
    assert env.client.get("/api/batches/1", headers=env.hdr("anna")).status_code == 200
    assert cell(env, 1, "anna").status_code == 200


def test_other_sheets_are_not_affected_and_the_rule_works_both_ways(env):
    start(env, 1, "anna")
    assert env.client.get("/api/qr/resolve/LOT-2", headers=env.hdr("ben")).status_code == 200
    start(env, 2, "ben")
    assert cell(env, 2, "ben").status_code == 200
    assert in_progress(cell(env, 2, "anna"))


def test_a_reading_saved_without_opening_also_takes_the_sheet(env):
    assert cell(env, 1, "anna", ).status_code == 200      # no open step: the first reading claims it
    assert in_progress(env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("ben")))


def test_supervisor_and_admin_are_not_affected(env):
    start(env, 1, "anna")
    assert env.client.get("/api/batches/1", headers=env.hdr("sup1")).status_code == 200
    assert env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("sup1")).status_code == 200
    assert env.client.post("/api/batches/1/open", headers=env.hdr("adm1")).status_code == 200
    assert env.client.get("/api/batches/1", headers=env.hdr("adm1")).status_code == 200


def test_offline_sync_does_not_apply_edits_to_a_sheet_in_progress_elsewhere(env):
    start(env, 1, "anna")
    body = {"mutations": [
        {"client_mutation_id": "x1", "batch_id": 1, "item_id": env.item_id, "column_key": "S1", "cell_value": "Pass"},
        {"client_mutation_id": "x2", "batch_id": 2, "item_id": env.item_id, "column_key": "S1", "cell_value": "Pass"}]}
    r = env.client.post("/api/sync/offline-queue", headers=env.hdr("ben"), json=body)
    assert r.status_code == 200
    assert r.json()["processed_mutations"] == 1 and r.json()["in_progress_lots"] == ["LOT-1"]
    db = env.Session()
    assert db.query(models.BatchCellResponse).filter_by(batch_id=1).count() == 0
    assert db.query(models.BatchCellResponse).filter_by(batch_id=2).count() == 1
    db.close()


def test_once_submitted_the_sheet_is_no_longer_in_progress(env):
    start(env, 1, "anna")
    cells = [{"item_id": env.item_id, "column_key": "S1", "cell_value": "Pass"}]
    r = env.client.post("/api/operator/batches/1/submit", headers=env.hdr("anna"),
                        json={"decision": "APPROVE", "clearance": "Lot cleared", "cells": cells})
    assert r.status_code == 200, r.text
    r = env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("ben"))
    assert r.status_code == 200 and r.json()["read_only"] is True          # visible, but read-only as before


def test_after_a_reinspection_the_next_operator_takes_the_sheet(env):
    """The lot comes back as pending with the previous round's operator still recorded: that must not lock out
    the operator who starts the new round."""
    start(env, 1, "anna")
    db = env.Session()
    lot = db.query(models.InspectionBatch).filter_by(batch_id=1).one()
    lot.status, lot.round, lot.operator_submitted_at = "CREATED_PENDING_OPERATOR", 2, None   # back for reinspection
    db.commit()
    db.close()
    assert env.client.post("/api/batches/1/open", headers=env.hdr("ben")).status_code == 200   # Ben starts round 2
    assert in_progress(env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("anna")))        # now it is Ben's
    assert env.client.get("/api/qr/resolve/LOT-1", headers=env.hdr("ben")).status_code == 200


def test_a_sheet_nobody_has_started_can_be_opened_by_either(env):
    assert env.client.get("/api/qr/resolve/LOT-3", headers=env.hdr("anna")).status_code == 200
    assert env.client.get("/api/qr/resolve/LOT-3", headers=env.hdr("ben")).status_code == 200
