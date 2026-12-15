"""Operators create lots by scanning the lot barcode; the Admin no longer creates lots.

A lot barcode is 25 letters and digits: 5 + the 11-character part number + 9. The first scan finds the
template for the part number (resolve answers NEW_LOT); the operator enters the number of parts in the lot
and starts it (POST /api/batches/start). Scanning the barcode again opens the same lot.

Most tests use the real routes on a throw-away in-memory SQLite database. The two-devices-at-once test
uses the PostgreSQL test database, because only a real database server shows the race.

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_operator_lots.py -v
"""
import os
import sys
import threading
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-operator-lots-0123456789")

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
from backend.app.lot_barcode import parse_lot_barcode
from backend.app.routes import admin_routes, batch_routes, qr_routes, quota_routes

PART = "18569M75T30"
LOT = "B4077" + PART + "191126C57"      # the example from the requirement
LOT_2 = "ZZ999" + PART + "000000001"     # another lot of the same part
OTHER_PART_LOT = "AAAAA" + "99999X99X99" + "BBBBBBBBB"  # a part with no template


@pytest.fixture()
def env(monkeypatch):
    monkeypatch.setattr(config, "LOT_SCAN_LIMIT", 2)
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)

    db = Session()
    db.add(models.SheetTemplate(sheet_id="SH-1", document_title="Insulation pipe", part_name="Pipe",
                                qr_code_value="QR-1", barcode_value="BC-1", part_no=PART, max_lot_quantity=300))
    for name, role in [("op1", "operator"), ("op2", "operator"), ("sup1", "supervisor"), ("adm1", "admin"),
                       ("boss", "super_admin")]:
        db.add(models.User(username=name, full_name=name.title(), password_hash=hash_password("x"), role=role))
    db.commit()
    db.close()

    app = FastAPI()
    for module in (admin_routes, batch_routes, qr_routes, quota_routes):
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


def resolve(e, code, who="op1"):
    return e.client.get(f"/api/qr/resolve/{code}", headers=e.hdr(who))


def start(e, code=LOT, qty=120, who="op1"):
    return e.client.post("/api/batches/start", headers=e.hdr(who), json={"code": code, "lot_quantity": qty})


def lots(e):
    db = e.Session()
    rows = db.query(models.InspectionBatch).all()
    out = [(b.lot_number, b.lot_quantity, b.status, b.prepared_by, b.sheet_id) for b in rows]
    db.close()
    return out


def detail_code(r):
    d = r.json().get("detail")
    return d.get("code") if isinstance(d, dict) else None


# ── Reading the barcode ──────────────────────────────────────────────────────────────────────────

def test_part_number_is_characters_6_to_16():
    got = parse_lot_barcode("B407718569M75T30191126C57")
    assert got.part_no == "18569M75T30" and got.lot_number == "B407718569M75T30191126C57"


def test_barcode_is_cleaned_before_reading():
    assert parse_lot_barcode("  b407718569m75t30191126c57\r\n").lot_number == LOT


@pytest.mark.parametrize("code", [LOT[:-1], LOT + "X", LOT[:10] + "-" + LOT[11:], "", "TAA:SHEET:SH-1"])
def test_other_codes_are_not_lot_barcodes(code):
    assert parse_lot_barcode(code) is None


# ── First scan, then start ───────────────────────────────────────────────────────────────────────

def test_first_scan_asks_for_the_quantity_and_creates_nothing(env):
    r = resolve(env, LOT)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["type"] == "NEW_LOT" and j["batch_id"] is None and j["sheet_id"] == "SH-1"
    assert j["data"]["part_no"] == PART and j["data"]["lot_number"] == LOT and j["data"]["max_lot_quantity"] == 300
    assert lots(env) == []
    assert env.client.get("/api/quota/me", headers=env.hdr("op1")).json()["used"] == 0


def test_starting_creates_one_lot_named_by_the_barcode(env):
    r = start(env, qty=120)
    assert r.status_code == 200, r.text
    assert r.json()["created"] is True
    [(number, qty, status, owner, sheet)] = lots(env)
    assert (number, qty, status, sheet) == (LOT, 120, "OPERATOR_IN_PROGRESS", "SH-1")
    assert owner is not None                                   # owned by the operator who started it
    assert env.client.get("/api/quota/me", headers=env.hdr("op1")).json()["used"] == 1


def test_scanning_again_opens_the_same_lot(env):
    batch_id = start(env).json()["batch_id"]
    r = resolve(env, LOT.lower())
    assert r.status_code == 200 and r.json()["type"] == "BATCH" and r.json()["batch_id"] == batch_id
    again = start(env, qty=50)                                 # a second start does not make a second lot
    assert again.status_code == 200 and again.json() == {"batch_id": batch_id, "created": False, "lot_number": LOT}
    assert len(lots(env)) == 1 and lots(env)[0][1] == 120     # and does not change the quantity


def test_each_lot_barcode_is_its_own_lot(env):
    a = start(env, LOT).json()["batch_id"]
    b = start(env, LOT_2).json()["batch_id"]
    assert a != b and len(lots(env)) == 2


def test_another_operator_cannot_take_a_lot_in_progress(env):
    start(env, who="op1")
    r = resolve(env, LOT, who="op2")
    assert r.status_code == 409 and detail_code(r) == "LOT_IN_PROGRESS"
    r = start(env, who="op2")
    assert r.status_code == 409 and detail_code(r) == "LOT_IN_PROGRESS"


# ── Quantity ─────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("qty", [None, 0, -1, 301, 1.5, "12", True])
def test_quantity_is_required_and_within_the_template_maximum(env, qty):
    r = start(env, qty=qty)
    assert r.status_code == 422, (qty, r.text)
    assert lots(env) == []


@pytest.mark.parametrize("qty", [1, 300])
def test_quantity_limits_are_inclusive(env, qty):
    assert start(env, qty=qty).status_code == 200


def test_quantity_message_names_the_maximum(env):
    r = start(env, qty=301)
    assert detail_code(r) == "BAD_LOT_QUANTITY" and "1 to 300" in r.json()["detail"]["message"]


# ── Codes that do not start a lot ────────────────────────────────────────────────────────────────

def test_part_without_a_template_says_so(env):
    for r in (resolve(env, OTHER_PART_LOT), start(env, OTHER_PART_LOT)):
        assert r.status_code == 404 and detail_code(r) == "NO_TEMPLATE_FOR_PART"
        assert "99999X99X99" in r.json()["detail"]["message"]
    assert lots(env) == []


@pytest.mark.parametrize("who, says", [
    ("adm1", "Create one in Templates"),            # only the Admin creates templates
    ("boss", "Ask the Admin"),                      # the Super Admin only views them
    ("op1", "Ask the Admin"),
    ("sup1", "Ask the Admin"),
])
def test_no_template_message_depends_on_who_scans(env, who, says):
    r = resolve(env, OTHER_PART_LOT, who=who)
    assert r.status_code == 404 and detail_code(r) == "NO_TEMPLATE_FOR_PART"
    msg = r.json()["detail"]["message"]
    assert says in msg and "99999X99X99" in msg
    if who == "adm1":
        assert "Ask the Admin" not in msg


def test_start_needs_a_lot_barcode(env):
    r = start(env, code="SH-1")
    assert r.status_code == 422 and detail_code(r) == "NOT_A_LOT_BARCODE"


@pytest.mark.parametrize("code", [PART, PART.lower(), "SH-1", "QR-1", "BC-1", "TAA:SHEET:SH-1"])
def test_a_template_code_alone_does_not_open_a_lot(env, code):
    start(env)                                                  # even when the part already has a lot
    r = resolve(env, code, who="sup1")
    assert r.status_code == 404 and detail_code(r) == "BATCH_NOT_CREATED", (code, r.text[:120])


def test_an_unknown_code_still_says_not_registered(env):
    r = resolve(env, "NO-SUCH-CODE")
    assert r.status_code == 404 and detail_code(r) == "NOT_REGISTERED"


# ── Who may start lots ───────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("who", ["sup1", "adm1", "boss"])
def test_only_operators_start_lots(env, who):
    r = resolve(env, LOT, who=who)
    assert r.status_code == 404 and detail_code(r) == "BATCH_NOT_CREATED"
    assert start(env, who=who).status_code == 403
    assert lots(env) == []


@pytest.mark.parametrize("who", ["adm1", "boss"])
def test_admin_lot_creation_routes_are_refused(env, who):
    body = {"sheet_id": "SH-1", "lot_number": "L-1", "lot_quantity": 3}
    assert env.client.post("/api/admin/batches", headers=env.hdr(who), json=body).status_code == 403
    r = env.client.post("/api/admin/batches/quick-register", headers=env.hdr(who),
                        json={"code": "L-2", "sheet_id": "SH-1", "line_name": "Line 1", "lot_quantity": 3})
    assert r.status_code == 403
    assert lots(env) == []


def test_old_start_from_template_route_is_gone(env):
    assert env.client.post("/api/qr/templates/SH-1/start", headers=env.hdr("op1")).status_code in (404, 405)
    assert lots(env) == []


def test_supervisor_opens_an_operator_lot_as_before(env):
    batch_id = start(env).json()["batch_id"]
    r = resolve(env, LOT, who="sup1")
    assert r.status_code == 200 and r.json()["batch_id"] == batch_id


# ── Daily slots ──────────────────────────────────────────────────────────────────────────────────

def test_a_new_lot_uses_a_slot_and_is_refused_when_none_are_left(env):
    assert start(env, LOT).status_code == 200
    assert start(env, LOT_2).status_code == 200
    third = "CCCCC" + PART + "CCCCCCCCC"
    r = resolve(env, third)
    assert r.status_code == 403 and detail_code(r) == "LOT_QUOTA_EXCEEDED"     # said at the scan
    r = start(env, third)
    assert r.status_code == 403 and detail_code(r) == "LOT_QUOTA_EXCEEDED"
    assert len(lots(env)) == 2                                                    # the third lot was not saved


def test_admin_has_no_daily_lot_meter(env):
    assert env.client.get("/api/quota/me", headers=env.hdr("adm1")).json()["action"] is None


# ── Two devices at once (PostgreSQL) ─────────────────────────────────────────────────────────────

def test_two_devices_starting_the_same_lot_create_exactly_one(client):
    from backend.app import lot_start
    from backend.app.database import SessionLocal

    part = uuid.uuid4().hex[:11].upper()
    code = "RACE1" + part + "RACE00001"
    db = SessionLocal()
    try:
        db.add(models.SheetTemplate(sheet_id=f"RACE-{part}", document_title="Race", part_no=part,
                                    qr_code_value=f"QR-RACE-{part}", barcode_value=f"BC-RACE-{part}"))
        db.commit()
        operator_id = db.query(models.User).filter(models.User.username == "santosh").one().user_id
    finally:
        db.close()

    barrier = threading.Barrier(2)
    results, errors = [], []

    def device():
        s = SessionLocal()
        try:
            user = s.query(models.User).filter(models.User.user_id == operator_id).one()
            barrier.wait()
            batch, created = lot_start.start_lot(s, user, code, 10)
            results.append((batch.batch_id, created))
        except Exception as exc:  # pragma: no cover - reported below
            errors.append(repr(exc))
        finally:
            s.close()

    threads = [threading.Thread(target=device) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert not errors, errors
    assert len(results) == 2 and results[0][0] == results[1][0]           # both devices got the same lot
    assert sorted(created for _, created in results) == [False, True]     # and only one created it
    db = SessionLocal()
    try:
        assert db.query(models.InspectionBatch).filter(models.InspectionBatch.lot_number == code).count() == 1
    finally:
        db.close()
