"""The supervisor cannot save a lot without the sheet's number of spot checks (3 by default), each with every
measurement. The number is set per template (Rules: spot checks per lot).

Through the real routes on a throw-away in-memory SQLite database.

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_supervisor_spot_checks.py -v
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-spot-check-tests-0123456789")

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

from backend.app import models
from backend.app.auth import create_access_token, hash_password
from backend.app.database import get_db
from backend.app.db_base import Base
from backend.app.routes import batch_routes, supervisor_routes


def build(pieces, with_dimension=True, spots=None):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    db = Session()
    extra = {} if spots is None else {"spot_check_count": spots}
    db.add(models.SheetTemplate(sheet_id="SH", document_title="T", qr_code_value="Q", barcode_value="B", part_no="P", **extra))
    db.add(models.User(username="sup1", full_name="Sup One", password_hash=hash_password("x"), role="supervisor"))
    db.commit()
    db.add(models.TemplateControlItem(
        sheet_id="SH", serial_no=1, stage_name="S", control_item_name="Surface", specification_content="ok",
        html_input_type="pf", row_mode="SERIAL_TICKBOX", sample_columns=[str(i) for i in range(1, pieces + 1)],
        assigned_role="operator"))
    if with_dimension:
        db.add(models.TemplateControlItem(
            sheet_id="SH", serial_no=2, stage_name="S", control_item_name="Width", specification_content="10",
            html_input_type="number", row_mode="NUMERIC_SAMPLE", sample_columns=["1"], assigned_role="operator",
            min_val=9, max_val=11))
    db.commit()
    items = {i.control_item_name: i.item_id for i in db.query(models.TemplateControlItem).all()}
    db.add(models.InspectionBatch(sheet_id="SH", lot_number="LOT-1", lot_quantity=pieces,
                                  status="OPERATOR_APPROVED", round=1))
    db.commit()
    for k in range(1, pieces + 1):
        db.add(models.BatchCellResponse(batch_id=1, item_id=items["Surface"], column_key=str(k), cell_value="Pass"))
    db.commit()
    db.close()

    app = FastAPI()
    app.include_router(supervisor_routes.router)
    app.include_router(batch_routes.router)

    def _db():
        d = Session()
        try:
            yield d
        finally:
            d.close()

    app.dependency_overrides[get_db] = _db
    client = TestClient(app, raise_server_exceptions=False)
    hdr = {"Authorization": "Bearer " + create_access_token({"sub": "sup1"})}
    assert client.post("/api/supervisor/lots/1/open", headers=hdr).status_code == 200
    return client, hdr, items, Session


def spot(client, hdr, col, r="OK"):
    return client.put(f"/api/supervisor/lots/1/spot/{col}", headers=hdr, json={"r": r})


def reading(client, hdr, items, col, value=10.0):
    return client.put(f"/api/supervisor/lots/1/spot/{col}/readings", headers=hdr,
                      json={"item_id": items["Width"], "value": value})


def sign(client, hdr):
    return client.post("/api/supervisor/lots/1/sign", headers=hdr)


def test_cannot_save_with_no_spot_checks():
    client, hdr, items, _ = build(5)
    r = sign(client, hdr)
    assert r.status_code == 422 and "0 of 3" in r.json()["detail"], r.text


def test_the_system_no_longer_picks_spot_checks_for_the_supervisor():
    client, hdr, items, Session = build(5)
    sign(client, hdr)
    db = Session()
    review = db.query(models.SupervisorLotReview).one()
    assert not review.spot_checks
    assert db.query(models.InspectionBatch).one().status == "SUPERVISOR_IN_PROGRESS"
    db.close()


def test_spot_checks_without_measurements_do_not_count():
    client, hdr, items, _ = build(5)
    for col in "123":
        assert spot(client, hdr, col).status_code == 200
    r = sign(client, hdr)
    assert r.status_code == 422 and "0 of 3" in r.json()["detail"], r.text


def test_two_measured_spot_checks_are_not_enough():
    client, hdr, items, _ = build(5)
    for col in "345":
        spot(client, hdr, col)
    for col in "34":
        reading(client, hdr, items, col)
    r = sign(client, hdr)
    assert r.status_code == 422 and "2 of 3" in r.json()["detail"], r.text


def test_three_measured_spot_checks_let_the_supervisor_save():
    client, hdr, items, Session = build(5)
    for col in "345":
        spot(client, hdr, col)
        assert reading(client, hdr, items, col).status_code == 200
    r = sign(client, hdr)
    assert r.status_code == 200, r.text
    db = Session()
    assert db.query(models.InspectionBatch).one().status == "APPROVED"
    assert set(db.query(models.SupervisorLotReview).one().spot_checks) == {"3", "4", "5"}
    db.close()


def test_an_item_with_a_sample_reading_needs_no_extra_spot_reading():
    client, hdr, items, Session = build(5)
    db = Session()
    db.add(models.BatchCellResponse(batch_id=1, item_id=items["Width"], column_key="1", cell_value="10"))
    db.commit()
    db.close()
    for col in "123":
        spot(client, hdr, col)
    for col in "23":
        reading(client, hdr, items, col)
    assert sign(client, hdr).status_code == 200


def test_a_lot_with_fewer_than_three_good_items_needs_one_per_good_item():
    client, hdr, items, _ = build(2)
    assert "0 of 2" in sign(client, hdr).json()["detail"]
    for col in "12":
        spot(client, hdr, col)
        reading(client, hdr, items, col)
    assert sign(client, hdr).status_code == 200


def test_a_lot_without_dimensions_only_needs_three_marked_spot_checks():
    client, hdr, items, _ = build(5, with_dimension=False)
    for col in "12":
        spot(client, hdr, col)
    assert sign(client, hdr).status_code == 422
    spot(client, hdr, "3")
    assert sign(client, hdr).status_code == 200


def test_the_templates_spot_check_number_decides_how_many_are_needed():
    client, hdr, items, _ = build(6, spots=5)
    for col in "1234":
        spot(client, hdr, col)
        reading(client, hdr, items, col)
    r = sign(client, hdr)
    assert r.status_code == 422 and "4 of 5" in r.json()["detail"], r.text
    spot(client, hdr, "5")
    reading(client, hdr, items, "5")
    assert sign(client, hdr).status_code == 200


def test_a_template_can_ask_for_a_single_spot_check():
    client, hdr, items, _ = build(5, spots=1)
    assert "0 of 1" in sign(client, hdr).json()["detail"]
    spot(client, hdr, "2")
    reading(client, hdr, items, "2")
    assert sign(client, hdr).status_code == 200


# ---- Spot checks are mandatory on every route that finishes a lot, not only Save ----

def three_measured_spots(client, hdr, items):
    for col in "345":
        assert spot(client, hdr, col).status_code == 200
        assert reading(client, hdr, items, col).status_code == 200


def test_the_older_review_call_cannot_approve_without_spot_checks():
    client, hdr, items, Session = build(5)
    for decision in ("APPROVE", "REJECT", "HOLD"):
        r = client.post("/api/supervisor/batches/1/review", headers=hdr,
                        json={"decision": decision, "hold_reason": "Other", "hold_note": "waiting"})
        assert r.status_code == 422 and "0 of 3" in r.json()["detail"], (decision, r.text)
    db = Session()
    assert db.query(models.InspectionBatch).one().status != "APPROVED"
    db.close()


def test_the_older_review_call_works_once_the_spot_checks_are_done():
    client, hdr, items, Session = build(5)
    three_measured_spots(client, hdr, items)
    r = client.post("/api/supervisor/batches/1/review", headers=hdr, json={"decision": "APPROVE"})
    assert r.status_code == 200, r.text


def test_no_report_preview_without_spot_checks():
    client, hdr, items, _ = build(5)
    r = client.get("/api/supervisor/lots/1/report.pdf", headers=hdr)
    assert r.status_code == 422 and "0 of 3" in r.json()["detail"]["message"], r.text
    three_measured_spots(client, hdr, items)
    r = client.get("/api/supervisor/lots/1/report.pdf", headers=hdr)
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf", r.text


def _put_on_hold(Session):
    db = Session()
    b = db.query(models.InspectionBatch).one()
    b.status = "ON_HOLD"
    db.commit()
    db.close()


def test_releasing_a_hold_cannot_approve_or_reject_without_spot_checks():
    client, hdr, items, Session = build(5)
    _put_on_hold(Session)
    for outcome in ("approve", "reject"):
        r = client.post("/api/batches/1/release-hold", headers=hdr, json={"outcome": outcome, "release_note": "checked"})
        assert r.status_code == 422 and "0 of 3" in r.json()["detail"], (outcome, r.text)
    db = Session()
    assert db.query(models.InspectionBatch).one().status == "ON_HOLD"
    db.close()


def test_releasing_a_hold_for_reinspection_needs_no_spot_checks():
    client, hdr, items, Session = build(5)
    _put_on_hold(Session)
    r = client.post("/api/batches/1/release-hold", headers=hdr, json={"outcome": "reinspect", "release_note": "redo"})
    assert r.status_code == 200, r.text


def test_releasing_a_hold_approves_once_the_spot_checks_are_done():
    client, hdr, items, Session = build(5)
    three_measured_spots(client, hdr, items)
    _put_on_hold(Session)
    r = client.post("/api/batches/1/release-hold", headers=hdr, json={"outcome": "approve", "release_note": "checked"})
    assert r.status_code == 200, r.text
    db = Session()
    assert db.query(models.InspectionBatch).one().status == "APPROVED"
    db.close()
