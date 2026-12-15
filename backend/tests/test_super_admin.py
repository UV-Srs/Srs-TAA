"""
Super Admin tests: only the Super Admin manages the team; Admins see the team read-only and keep
every other admin feature; the Super Admin has the full admin portal; there is only one Super Admin.

Same rules as the other API tests: they only run against a disposable PostgreSQL database
(TAA_TEST_DATABASE_URL), see conftest.py.
"""
import uuid

import pytest
from sqlalchemy.exc import IntegrityError


def _uniq(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _new_user(role="operator"):
    username = _uniq("sa")
    return {"username": username, "full_name": "Test User", "password": "Passw0rd!x", "role": role}


def _user_id(client, headers, username):
    users = client.get("/api/admin/users", headers=headers).json()
    return next(u["user_id"] for u in users if u["username"] == username)


# ── Super Admin manages the team ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("role", ["admin", "supervisor", "operator"])
def test_super_admin_can_add_edit_deactivate_and_delete_team_members(client, super_admin, role):
    payload = _new_user(role)
    r = client.post("/api/admin/users", headers=super_admin, json=payload)
    assert r.status_code == 200, r.text
    uid = r.json()["user_id"]
    assert r.json()["role"] == role

    r = client.put(f"/api/admin/users/{uid}", headers=super_admin, json={"full_name": "Renamed Person"})
    assert r.status_code == 200 and r.json()["full_name"] == "Renamed Person"

    assert client.patch(f"/api/admin/users/{uid}/deactivate", headers=super_admin).status_code == 200
    assert client.patch(f"/api/admin/users/{uid}/activate", headers=super_admin).status_code == 200
    assert client.delete(f"/api/admin/users/{uid}", headers=super_admin).status_code == 200


def test_super_admin_cannot_create_or_promote_to_another_super_admin(client, super_admin):
    r = client.post("/api/admin/users", headers=super_admin, json=_new_user("super_admin"))
    assert r.status_code == 400

    r = client.post("/api/admin/users", headers=super_admin, json=_new_user("operator"))
    uid = r.json()["user_id"]
    assert client.put(f"/api/admin/users/{uid}", headers=super_admin, json={"role": "super_admin"}).status_code == 400


def test_unknown_role_is_refused(client, super_admin):
    assert client.post("/api/admin/users", headers=super_admin, json=_new_user("manager")).status_code == 400


def test_the_super_admin_account_cannot_be_changed_through_the_api(client, super_admin):
    me = _user_id(client, super_admin, "superadmin")
    assert client.put(f"/api/admin/users/{me}", headers=super_admin, json={"full_name": "x"}).status_code == 403
    assert client.patch(f"/api/admin/users/{me}/deactivate", headers=super_admin).status_code == 403
    assert client.delete(f"/api/admin/users/{me}", headers=super_admin).status_code == 403


# ── Admin: team is view only ──────────────────────────────────────────────────────────────────────

def test_admin_can_see_the_whole_team_including_admins_and_the_super_admin(client, admin):
    r = client.get("/api/admin/users", headers=admin)
    assert r.status_code == 200
    roles = {u["role"] for u in r.json()}
    assert {"super_admin", "admin", "supervisor", "operator"} <= roles


def test_admin_cannot_add_edit_deactivate_or_delete_anyone(client, admin, super_admin):
    target = client.post("/api/admin/users", headers=super_admin, json=_new_user("operator")).json()["user_id"]

    assert client.post("/api/admin/users", headers=admin, json=_new_user("operator")).status_code == 403
    assert client.put(f"/api/admin/users/{target}", headers=admin, json={"full_name": "x"}).status_code == 403
    assert client.patch(f"/api/admin/users/{target}/deactivate", headers=admin).status_code == 403
    assert client.patch(f"/api/admin/users/{target}/activate", headers=admin).status_code == 403
    assert client.delete(f"/api/admin/users/{target}", headers=admin).status_code == 403
    # still there and unchanged
    still = next(u for u in client.get("/api/admin/users", headers=admin).json() if u["user_id"] == target)
    assert still["is_active"] is True


def test_supervisor_and_operator_cannot_see_or_manage_the_team(client, operator, supervisor):
    for h in (operator, supervisor):
        assert client.get("/api/admin/users", headers=h).status_code == 403
        assert client.post("/api/admin/users", headers=h, json=_new_user("operator")).status_code == 403


def test_admin_keeps_the_other_admin_features(client, admin):
    for path in ("/api/admin/sheets", "/api/admin/progress", "/api/admin/audit-logs/search",
                 "/api/supervisor/workspace", "/api/notifications/page"):
        assert client.get(path, headers=admin).status_code == 200, path


# ── Super Admin: the full admin portal ────────────────────────────────────────────────────────────

def test_super_admin_has_the_admin_dashboard_and_screens(client, super_admin):
    for path in ("/api/admin/sheets", "/api/admin/progress", "/api/admin/audit-logs/search",
                 "/api/admin/audit-logs/actions", "/api/supervisor/workspace", "/api/batches",
                 "/api/notifications/page"):
        assert client.get(path, headers=super_admin).status_code == 200, path


def test_super_admin_sees_notifications_sent_to_the_admins(client, super_admin):
    # A user change alerts the admins (kind "user"); the Super Admin's bell shows it as well.
    payload = _new_user("operator")
    uid = client.post("/api/admin/users", headers=super_admin, json=payload).json()["user_id"]
    client.patch(f"/api/admin/users/{uid}/deactivate", headers=super_admin)
    page = client.get("/api/notifications/page", headers=super_admin, params={"kind": "user", "page_size": 50}).json()
    assert any(payload["username"] in n["text"] for n in page["items"])


def test_login_returns_the_super_admin_role(client):
    r = client.post("/api/auth/login", json={"username": "superadmin", "password": "super@123"})
    assert r.status_code == 200 and r.json()["user"]["role"] == "super_admin"


# ── Only one Super Admin ──────────────────────────────────────────────────────────────────────────

def test_database_refuses_a_second_super_admin(client):
    from backend.app.auth import hash_password
    from backend.app.database import SessionLocal
    from backend.app.models import User

    db = SessionLocal()
    try:
        db.add(User(username=_uniq("second"), full_name="Second", password_hash=hash_password("x"),
                    role="super_admin", is_active=True))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    finally:
        db.close()


# ── Super Admin: templates and lots are view only ─────────────────────────────────────────────────

def _sheet_body(sheet_id):
    row = {
        "serial_no": 1, "display_order": 1, "stage_name": "Appearance", "control_item_name": "Label",
        "specification_content": "", "application_method": "Visual", "normal_frequency": "100%",
        "ifm_frequency": "200%", "assigned_role": "operator", "is_supervisor_checkpoint": False,
        "visible_to_operator": True, "editable_by_operator": True, "visible_to_supervisor": True,
        "is_required": True, "min_val": None, "max_val": None, "unit": None,
        "row_mode": "SERIAL_TICKBOX", "html_input_type": "pf", "sample_columns": ["1", "2", "3"],
    }
    # Part numbers are exactly 11 letters and digits (characters 6 to 16 of a lot barcode).
    return {"sheet_id": sheet_id, "document_title": f"Test {sheet_id}", "part_no": uuid.uuid4().hex[:11].upper(),
            "part_category": "MAIN PART", "control_items": [row]}


def _lot_barcode(part_no):
    """A new 25-character lot barcode for this part: 5 characters + part number + 9 characters."""
    return uuid.uuid4().hex[:5].upper() + part_no + uuid.uuid4().hex[:9].upper()


@pytest.fixture(scope="module")
def admin_sheet(client, admin):
    body = _sheet_body(_uniq("SA").upper())
    r = client.post("/api/admin/sheets", json=body, headers=admin)
    assert r.status_code == 200, r.text
    return r.json()


def test_super_admin_can_view_templates_but_not_create_or_edit_them(client, super_admin, admin_sheet):
    listed = client.get("/api/admin/sheets", headers=super_admin)
    assert listed.status_code == 200
    assert any(s["sheet_id"] == admin_sheet["sheet_id"] for s in listed.json())
    one = client.get(f"/api/admin/sheets/{admin_sheet['sheet_id']}", headers=super_admin)
    assert one.status_code == 200

    assert client.post("/api/admin/sheets", headers=super_admin, json=_sheet_body(_uniq("SB").upper())).status_code == 403
    body = _sheet_body(admin_sheet["sheet_id"])
    body["document_title"] = "Changed by super admin"
    assert client.put(f"/api/admin/sheets/{admin_sheet['sheet_id']}", headers=super_admin, json=body).status_code == 403
    still = client.get(f"/api/admin/sheets/{admin_sheet['sheet_id']}", headers=super_admin).json()
    assert still["document_title"] == admin_sheet["document_title"]


def test_templates_show_the_name_of_the_admin_who_created_them(client, super_admin, admin, admin_sheet):
    assert admin_sheet["created_by_name"] == "Yuvraj Singh"
    for h in (admin, super_admin):
        listed = next(s for s in client.get("/api/admin/sheets", headers=h).json() if s["sheet_id"] == admin_sheet["sheet_id"])
        assert listed["created_by_name"] == "Yuvraj Singh"


def test_super_admin_cannot_create_lots(client, super_admin, admin_sheet):
    r = client.post("/api/admin/batches", headers=super_admin,
                    json={"sheet_id": admin_sheet["sheet_id"], "lot_number": _uniq("LOT"), "lot_quantity": 10})
    assert r.status_code == 403
    r = client.post("/api/admin/batches/quick-register", headers=super_admin,
                    json={"code": _uniq("LOT"), "sheet_id": admin_sheet["sheet_id"], "product_name": "P",
                          "line_name": "Line 1", "lot_quantity": 10})
    assert r.status_code == 403
    # Scanning a lot barcode that has no lot yet does not create one for the Super Admin either.
    code = _lot_barcode(admin_sheet["part_no"])
    r = client.get(f"/api/qr/resolve/{code}", headers=super_admin)
    assert r.status_code == 404 and "BATCH_NOT_CREATED" in r.text
    r = client.post("/api/batches/start", headers=super_admin, json={"code": code, "lot_quantity": 10})
    assert r.status_code == 403
    assert not [b for b in client.get("/api/batches", headers=super_admin).json() if b["sheet_id"] == admin_sheet["sheet_id"]]


def test_admin_creates_templates_but_not_lots(client, admin, admin_sheet):
    r = client.post("/api/admin/batches", headers=admin,
                    json={"sheet_id": admin_sheet["sheet_id"], "lot_number": _uniq("LOT"), "lot_quantity": 10})
    assert r.status_code == 403
    r = client.post("/api/batches/start", headers=admin,
                    json={"code": _lot_barcode(admin_sheet["part_no"]), "lot_quantity": 10})
    assert r.status_code == 403


def test_no_daily_lot_quota_for_super_admin_or_admin(client, super_admin, admin):
    for h in (super_admin, admin):
        mine = client.get("/api/quota/me", headers=h).json()
        assert mine["action"] is None and mine["limit"] is None, "no 'Lots created today': they create no lots"


# ── Super Admin scanning: open the lot if it exists, otherwise "lot not created" ──────────────────

def test_super_admin_scan_opens_an_existing_lot(client, admin, operator, super_admin):
    sheet = client.post("/api/admin/sheets", headers=admin, json=_sheet_body(_uniq("SC").upper())).json()
    code = _lot_barcode(sheet["part_no"])
    made = client.post("/api/batches/start", headers=operator, json={"code": code, "lot_quantity": 10})
    assert made.status_code == 200, made.text
    r = client.get(f"/api/qr/resolve/{code}", headers=super_admin)
    assert r.status_code == 200 and r.json()["batch_id"] == made.json()["batch_id"]


def test_super_admin_scan_of_a_template_without_a_lot_says_lot_not_created(client, admin, super_admin):
    sheet = client.post("/api/admin/sheets", headers=admin, json=_sheet_body(_uniq("SN").upper())).json()
    r = client.get(f"/api/qr/resolve/{sheet['part_no']}", headers=super_admin)
    assert r.status_code == 404 and r.json()["detail"]["code"] == "BATCH_NOT_CREATED"
    # The Admin still gets the template back (to open it in Templates).
    assert client.get(f"/api/qr/resolve/{sheet['part_no']}", headers=admin).json()["type"] == "TEMPLATE"


def test_super_admin_scan_of_an_unknown_code_leaves_no_create_lot_prompt(client, super_admin):
    code = _uniq("UNKNOWN").upper()
    r = client.get(f"/api/qr/resolve/{code}", headers=super_admin)
    assert r.status_code == 404 and r.json()["detail"]["code"] == "NOT_REGISTERED"
    # The pending-scan store that opened the Admin's create-lot popup is gone.
    assert client.get("/api/qr/pending-scan", headers=super_admin).status_code == 404
