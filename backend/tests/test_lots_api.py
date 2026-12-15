"""
Paged lot lists (GET /api/lots): paging, filters, search, sort, who may call it, and that every row
shows the same numbers as the endpoints the tables used before (/api/admin/progress and the
supervisor workspace).

Same rules as the other API tests: they only run against a disposable PostgreSQL database
(TAA_TEST_DATABASE_URL), see conftest.py.
"""
import uuid

import pytest


def _uniq(prefix: str) -> str:
    return f"{prefix}{uuid.uuid4().hex[:8]}".upper()


def _sheet_body(sheet_id, part_no):
    row = {
        "serial_no": 1, "display_order": 1, "stage_name": "Appearance", "control_item_name": "Label",
        "specification_content": "", "application_method": "Visual", "normal_frequency": "100%",
        "ifm_frequency": "200%", "assigned_role": "operator", "is_supervisor_checkpoint": False,
        "visible_to_operator": True, "editable_by_operator": True, "visible_to_supervisor": True,
        "is_required": True, "min_val": None, "max_val": None, "unit": None,
        "row_mode": "SERIAL_TICKBOX", "html_input_type": "pf", "sample_columns": ["1", "2", "3"],
    }
    return {"sheet_id": sheet_id, "document_title": f"Test {sheet_id}", "part_no": part_no,
            "part_category": "MAIN PART", "control_items": [row]}


def _part_no() -> str:
    """A new 11-character part number (templates require exactly 11 letters and digits)."""
    return uuid.uuid4().hex[:11].upper()


def _add_lot(sheet_id: str, code: str, qty: int = 3) -> str:
    """A lot waiting for its operator (status "registered"), written straight to the test database: the
    Admin no longer creates lots, and an operator's lot starts in progress."""
    from backend.app.database import SessionLocal
    from backend.app.models import InspectionBatch

    db = SessionLocal()
    try:
        db.add(InspectionBatch(sheet_id=sheet_id, lot_number=code, lot_quantity=qty,
                               status="CREATED_PENDING_OPERATOR", round=1))
        db.commit()
    finally:
        db.close()
    return code


@pytest.fixture(scope="module")
def five_lots(client, admin):
    """One template (its own part number) with five lots, created oldest to newest."""
    part = _part_no()
    sheet_id = _uniq("SHL")
    r = client.post("/api/admin/sheets", headers=admin, json=_sheet_body(sheet_id, part))
    assert r.status_code == 200, r.text
    codes = [_add_lot(sheet_id, _uniq(f"LT{i}")) for i in range(5)]
    return {"part": part, "sheet_id": sheet_id, "codes": codes}


def _page(client, h, **params):
    r = client.get("/api/lots", headers=h, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_pages_of_the_requested_size_with_totals(client, admin, five_lots):
    first = _page(client, admin, part=five_lots["part"], page_size=2, page=1, sort="created")
    assert first["total"] == 5 and first["page_size"] == 2 and len(first["items"]) == 2
    second = _page(client, admin, part=five_lots["part"], page_size=2, page=2, sort="created")
    third = _page(client, admin, part=five_lots["part"], page_size=2, page=3, sort="created")
    assert len(second["items"]) == 2 and len(third["items"]) == 1
    seen = [i["code"] for p in (first, second, third) for i in p["items"]]
    assert sorted(seen) == sorted(five_lots["codes"]) and len(set(seen)) == 5, "every lot once, no repeats"
    # newest lot first
    assert seen == list(reversed(five_lots["codes"]))
    assert first["total_all"] >= 5
    assert five_lots["part"] in first["part_numbers"]


def test_rows_carry_only_table_fields(client, admin, five_lots):
    row = _page(client, admin, part=five_lots["part"], page_size=1)["items"][0]
    assert "parts" not in row and "dims" not in row and "columns" not in row
    assert row["part_no"] == five_lots["part"] and row["status"] == "registered" and row["qty"] == 3


def test_status_filter(client, admin, five_lots):
    assert _page(client, admin, part=five_lots["part"], status="registered")["total"] == 5
    assert _page(client, admin, part=five_lots["part"], status="completed")["total"] == 0
    assert _page(client, admin, part=five_lots["part"], status="no-such-status")["total"] == 0


def test_search_and_exact_code(client, admin, five_lots):
    code = five_lots["codes"][2]
    found = _page(client, admin, q=code[2:8].lower())
    assert any(i["code"] == code for i in found["items"])
    exact = _page(client, admin, code=code.lower(), page_size=1)
    assert exact["total"] == 1 and exact["items"][0]["code"] == code
    assert _page(client, admin, q="no-lot-like-this-" + uuid.uuid4().hex)["total"] == 0


def test_page_size_is_capped(client, admin):
    assert client.get("/api/lots", headers=admin, params={"page_size": 101}).status_code == 422
    assert client.get("/api/lots", headers=admin, params={"page": 0}).status_code == 422


def test_admin_and_super_admin_only_for_now(client, admin, super_admin, operator, supervisor):
    assert client.get("/api/lots", headers=admin).status_code == 200
    assert client.get("/api/lots", headers=super_admin).status_code == 200
    for h in (operator, supervisor):
        assert client.get("/api/lots", headers=h).status_code == 403


def test_numbers_match_the_endpoints_the_tables_used_before(client, admin):
    """Every lot: the dashboard's bad count and items checked equal /api/admin/progress, and the Lots page's
    bad count (operator NG), name, quantity and status equal the supervisor workspace."""
    progress = {b["batch_id"]: b for b in client.get("/api/admin/progress", headers=admin).json()["batches"]}
    ws = client.get("/api/supervisor/workspace", headers=admin).json()
    ws_lots = {l["id"]: l for l in ws["lots"]}
    rows = []
    page = 1
    while True:
        res = _page(client, admin, page=page, page_size=100)
        rows += res["items"]
        if page * 100 >= res["total"]:
            break
        page += 1
    assert len(rows) == len(progress) == len(ws_lots)
    for r in rows:
        p, w = progress[r["id"]], ws_lots[r["id"]]
        assert r["ng_count"] == p["ng_count"] and r["items_checked"] == p["items_checked"], r["code"]
        assert r["prepared_by_name"] == p["operator_name"] and r["checked_by_name"] == p["supervisor_name"]
        assert r["operator_ng"] == sum(1 for x in w["parts"] if x and x["r"] == "NG"), r["code"]
        assert (r["name"], r["qty"], r["status"], r["rev"]) == (w["name"], w["qty"], w["status"], w["rev"])


def test_activity_sort_matches_the_lots_page_order(client, admin):
    """sort=activity: newest state change first; lots without one last, oldest first (the old browser sort)."""
    ws = client.get("/api/supervisor/workspace", headers=admin).json()
    from datetime import datetime

    def ts(l):
        return datetime.fromisoformat(l["ts"].replace("Z", "+00:00")).timestamp() if l["ts"] else 0
    expected = [l["id"] for l in sorted(ws["lots"], key=lambda l: -ts(l))]  # stable: workspace is oldest first
    got = [i["id"] for i in _page(client, admin, page_size=100, sort="activity")["items"]]
    assert got == expected[:100]


def test_updated_sort_is_latest_change_first(client, admin):
    """sort=updated (Lots page): newest "Updated" first, with Updated = last change or creation time."""
    from datetime import datetime

    items = _page(client, admin, page_size=100, sort="updated")["items"]
    assert all(i["updated_at"] and i["updated_at"].endswith("Z") for i in items)
    times = [datetime.fromisoformat(i["updated_at"].replace("Z", "+00:00")) for i in items]
    assert times == sorted(times, reverse=True)
