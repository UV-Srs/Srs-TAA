"""
Paged lists that replaced "download everything and page in the browser":

- GET /api/supervisor/workspace?lot_id=   one lot only
- GET /api/supervisor/lots                supervisor Lots list (order and filters of the old svRows)
- GET /api/supervisor/dashboard           supervisor dashboard numbers
- GET /api/batches/mine, /api/batches/find  operator home list, lookup by barcode
- GET /api/admin/team                     Team tables with each person's numbers
- GET /api/admin/sheet-list               Templates table with counts
- GET /api/admin/audit-logs/search        rows now carry the lot barcode

Each list is compared with the old browser calculation run on the full data (the workspace / old endpoints).
Same rules as the other API tests: a disposable PostgreSQL database (TAA_TEST_DATABASE_URL), see conftest.py.
"""
from datetime import datetime, timedelta, timezone

from backend.tests.test_dashboard_api import _bad, _ms, _oos

IST = timezone(timedelta(hours=5, minutes=30))


def _ws(client, h):
    r = client.get("/api/supervisor/workspace", headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _today(iso):
    return bool(iso) and datetime.fromtimestamp(_ms(iso) / 1000, IST).date() == datetime.now(IST).date()


def _short(name):
    import re
    parts = re.sub(r"\s*\([^)]*\)\s*$", "", name or "").split()
    if not parts:
        return ""
    return f"{parts[0]} {parts[-1][0]}." if len(parts) > 1 else parts[0]


# ── one-lot workspace ─────────────────────────────────────────────────────────────────────────────

def test_workspace_for_one_lot_or_none(client, admin):
    full = _ws(client, admin)
    assert full["lots"], "the test data has lots"
    lot = full["lots"][0]
    one = client.get("/api/supervisor/workspace", headers=admin, params={"lot_id": lot["id"]}).json()
    assert [l["id"] for l in one["lots"]] == [lot["id"]]
    assert one["lots"][0] == lot, "same lot detail as the full workspace"
    assert set(one["templates"]) == {lot["sheetId"]}
    none = client.get("/api/supervisor/workspace", headers=admin, params={"lot_id": 0}).json()
    assert none["lots"] == [] and none["templates"] == {} and none["users"] and none["me"]
    missing = client.get("/api/supervisor/workspace", headers=admin, params={"lot_id": 99999999}).json()
    assert missing["lots"] == []


# ── supervisor Lots list ──────────────────────────────────────────────────────────────────────────

RANK = {"New": 0, "Pending": 1, "On hold": 2, "Completed": 3}


def _sv_status(l):
    if l["status"] == "supervisor":
        return "Pending" if l["supSeen"] else "New"
    return "On hold" if l["status"] == "onhold" else "Completed"


def _sv_rows(ws, pre="", op_id=None, q=""):
    rows = [l for l in ws["lots"] if l["status"] in ("supervisor", "onhold", "completed")]
    if pre == "returned":
        rows = [l for l in rows if l["status"] == "supervisor" and l.get("returnNote")]
    if pre == "onhold":
        rows = [l for l in rows if l["status"] == "onhold"]
    if pre == "oos":
        rows = [l for l in rows if l["status"] == "supervisor" and _oos(ws, l)]
    if op_id:
        rows = [l for l in rows if ((l["op"] or {}).get("by") or {}).get("id") == op_id]
    if q:
        rows = [l for l in rows if q.upper() in l["code"].upper() or q.upper() in l["name"].upper()]
    ts = lambda l: _ms(l["ts"]) or 0
    return sorted(rows, key=lambda l: (RANK[_sv_status(l)], -ts(l) if _sv_status(l) == "Completed" else ts(l)))


def test_supervisor_lots_match_the_old_list(client, supervisor):
    ws = _ws(client, supervisor)
    for pre in ("", "returned", "onhold", "oos"):
        want = [l["id"] for l in _sv_rows(ws, pre)]
        got = client.get("/api/supervisor/lots", headers=supervisor, params={"pre": pre, "page_size": 100}).json()
        assert got["total"] == len(want), pre
        assert [l["id"] for l in got["lots"]] == want[:100], pre
        assert set(got["templates"]) == {l["sheetId"] for l in got["lots"]}


def test_supervisor_lots_pages_and_code_lookup(client, supervisor, admin):
    all_rows = client.get("/api/supervisor/lots", headers=supervisor, params={"page_size": 100}).json()
    if all_rows["total"] >= 2:
        p2 = client.get("/api/supervisor/lots", headers=supervisor, params={"page": 2, "page_size": 1}).json()
        assert p2["lots"][0]["id"] == all_rows["lots"][1]["id"]
    any_lot = _ws(client, admin)["lots"][0]
    hit = client.get("/api/supervisor/lots", headers=supervisor, params={"code": any_lot["code"].lower()}).json()
    assert hit["total"] == 1 and hit["lots"][0]["id"] == any_lot["id"], "code lookup finds any status"


def test_supervisor_lists_are_not_for_operators(client, operator):
    assert client.get("/api/supervisor/lots", headers=operator).status_code == 403
    assert client.get("/api/supervisor/dashboard", headers=operator).status_code == 403


# ── supervisor dashboard ──────────────────────────────────────────────────────────────────────────

def test_supervisor_dashboard_matches_the_old_screen(client, supervisor):
    ws = _ws(client, supervisor)
    lots = ws["lots"]
    pend = [l for l in lots if l["status"] == "supervisor"]
    oldest = sorted(pend, key=lambda l: _ms(l["ts"]) or 0)[0] if pend else None
    me = ws["me"]["id"]
    mine = [l for l in lots if ((l["sup"] or {}).get("by") or {}).get("id") == me and l["status"] in ("completed", "onhold")]
    mine_t = [l for l in mine if _today((l["sup"] or {}).get("at"))]

    def readings(l):
        params = ws["templates"][l["sheetId"]]["params"]
        n = l["qty"] or len(l["parts"])
        return sum(min(len(p["samples"]), n) if n else len(p["samples"]) for p in params)

    fc = {}
    for l in lots:
        for p in l["parts"]:
            if _bad(p):
                for x in p["ng"]:
                    fc[x["id"]] = fc.get(x["id"], 0) + 1
    ops = []
    for u in sorted((u for u in ws["users"] if u["role"] == "operator" and u["active"]), key=lambda u: u["id"]):
        cur = next((l for l in lots if l["status"] == "operator" and (l.get("opBy") or {}).get("id") == u["id"]), None)
        tl = [l for l in lots if ((l["op"] or {}).get("by") or {}).get("id") == u["id"] and _today(l["op"]["at"])]
        ops.append({"id": u["id"], "current": {"code": cur["code"], "done": sum(1 for p in cur["parts"] if p), "total": len(cur["parts"])} if cur else None,
                    "lots_today": len(tl), "items_today": sum(l["qty"] for l in tl),
                    "bad_today": sum(1 for l in tl for p in l["parts"] if _bad(p))})

    got = client.get("/api/supervisor/dashboard", headers=supervisor).json()
    assert got["waiting"] == len(pend)
    assert got["oldest_wait_ts"] == (None if not oldest or any(l["ts"] is None for l in pend) else oldest["ts"])
    assert got["on_hold"] == sum(1 for l in lots if l["status"] == "onhold")
    assert got["reopened"] == sum(1 for l in pend if l.get("returnNote"))
    assert got["out_of_spec"] == sum(1 for l in pend if _oos(ws, l))
    assert [{k: o[k] for k in ("id", "current", "lots_today", "items_today", "bad_today")} for o in got["operators"]] == ops
    assert got["reviewed_today"] == len(mine_t) and got["reviewed_total"] == len(mine)
    assert got["readings_today"] == sum(readings(l) for l in mine_t)
    assert [(c["id"], c["count"]) for c in got["failed_checks"]] == sorted(fc.items(), key=lambda kv: -kv[1])[:4]


# ── operator home ─────────────────────────────────────────────────────────────────────────────────

def test_operator_home_lists_only_my_lots_unfinished_first(client, operator):
    everything = client.get("/api/batches", headers=operator).json()
    me = client.get("/api/auth/me", headers=operator).json()["user_id"]
    mine = [b for b in everything if b["prepared_by"] == me]
    waiting = ("CREATED_PENDING_OPERATOR", "OPERATOR_IN_PROGRESS", "pending", "op_progress")
    ts = lambda b: datetime.fromisoformat(b["updated_at"] or b["created_at"]).timestamp()
    want = sorted(mine, key=lambda b: (0 if b["status"] in waiting else 1, -ts(b)))
    got = client.get("/api/batches/mine", headers=operator, params={"page_size": 100}).json()
    assert got["total"] == len(mine) == got["today"]["total"]
    assert [b["batch_id"] for b in got["items"]] == [b["batch_id"] for b in want][:100]
    done_today = [b for b in mine if b["operator_submitted_at"] and _today(b["operator_submitted_at"] + "Z")]
    assert got["today"]["lots"] == len(done_today)
    assert got["today"]["items"] == sum(b["lot_quantity"] or 0 for b in done_today)
    assert got["today"]["bad"] == sum(b["bad_item_count"] for b in done_today)


def test_find_lot_by_barcode(client, operator, admin):
    lot = _ws(client, admin)["lots"][0]
    r = client.get("/api/batches/find", headers=operator, params={"code": lot["code"].lower()})
    assert r.status_code == 200 and r.json()["batch_id"] == lot["id"]
    assert client.get("/api/batches/find", headers=operator, params={"code": "NO-SUCH-LOT-XYZ"}).status_code == 404


# ── Team ──────────────────────────────────────────────────────────────────────────────────────────

def test_team_numbers_match_the_old_page(client, admin):
    ws = _ws(client, admin)
    lots = ws["lots"]
    insp = [l for l in lots if l["op"]]
    rev = [l for l in lots if l["sup"] and l["status"] in ("completed", "onhold")]
    dec = lambda ls, v: sum(1 for l in ls for p in l["parts"] if _bad(p) and p.get("disp") == v)

    ops = client.get("/api/admin/team", headers=admin, params={"role": "operator", "page_size": 1000}).json()
    for u in ops["items"]:
        ls = [l for l in insp if l["op"]["by"] and l["op"]["by"]["id"] == u["user_id"]]
        items = sum(l["qty"] for l in ls)
        bad = sum(1 for l in ls for p in l["parts"] if _bad(p))
        cur = next((l for l in lots if l["status"] == "operator" and (l.get("opBy") or {}).get("id") == u["user_id"]), None)
        assert u["stats"] == {"lots": len(ls), "items": items, "bad": bad, "rate": (bad / items * 100) if items else 0,
                              "current": {"code": cur["code"], "done": sum(1 for p in cur["parts"] if p), "qty": cur["qty"]} if cur else None}

    sups = client.get("/api/admin/team", headers=admin, params={"role": "supervisor", "page_size": 1000}).json()
    for u in sups["items"]:
        ls = [l for l in rev if l["sup"]["by"] and l["sup"]["by"]["id"] == u["user_id"]]
        cur = next((l for l in lots if (l.get("lockBy") or {}).get("id") == u["user_id"] and l["status"] in ("supervisor", "onhold")), None)
        assert u["stats"] == {"lots": len(ls), "approved": dec(ls, "Approved"), "on_hold": dec(ls, "On hold"),
                              "rejected": dec(ls, "Rejected"), "out_of_spec": sum(_oos(ws, l) for l in ls),
                              "reviewing": cur is not None}

    users = client.get("/api/admin/users", headers=admin).json()
    for role in ("operator", "supervisor", "admin"):
        page = client.get("/api/admin/team", headers=admin, params={"role": role, "page_size": 1000}).json()
        assert page["total"] == sum(1 for u in users if u["role"] == role)
    assert "super_admin" not in {u["role"] for r in ("operator", "supervisor", "admin")
                                 for u in client.get("/api/admin/team", headers=admin, params={"role": r}).json()["items"]}


def test_team_pages(client, admin, super_admin):
    # Make sure there are at least two operators, then check paging.
    for _ in range(2):
        import uuid
        n = f"pg{uuid.uuid4().hex[:8]}"
        client.post("/api/admin/users", headers=super_admin, json={"username": n, "full_name": "Paged Operator", "password": "Passw0rd!x", "role": "operator"})
    full = client.get("/api/admin/team", headers=admin, params={"role": "operator", "page_size": 1000}).json()
    p2 = client.get("/api/admin/team", headers=admin, params={"role": "operator", "page": 2, "page_size": 1}).json()
    assert p2["total"] == full["total"] and p2["items"][0]["user_id"] == full["items"][1]["user_id"]


def test_team_is_admin_only(client, operator, supervisor):
    for h in (operator, supervisor):
        assert client.get("/api/admin/team", headers=h, params={"role": "operator"}).status_code == 403


# ── Templates ─────────────────────────────────────────────────────────────────────────────────────

def test_sheet_list_counts_match_the_old_table(client, admin):
    sheets = client.get("/api/admin/sheets", headers=admin).json()
    batches = client.get("/api/batches", headers=admin).json()
    rows = client.get("/api/admin/sheet-list", headers=admin, params={"page_size": 100}).json()
    assert rows["total"] == len(sheets)
    assert [r["sheet_id"] for r in rows["items"]] == [s["sheet_id"] for s in sheets][:100], "same order (newest first)"
    by_id = {s["sheet_id"]: s for s in sheets}
    for r in rows["items"]:
        s = by_id[r["sheet_id"]]
        sup = sum(1 for i in s["control_items"] if i["assigned_role"] == "supervisor")
        assert r["supervisor_dimensions"] == sup and r["operator_checks"] == len(s["control_items"]) - sup
        assert r["lots"] == sum(1 for b in batches if b["sheet_id"] == r["sheet_id"])
        assert r["inspected_lots"] == sum(1 for b in batches if b["sheet_id"] == r["sheet_id"] and b["status"] != "CREATED_PENDING_OPERATOR")
        assert r["created_by_name"] == s["created_by_name"]
        assert "control_items" not in r


def test_sheet_list_search_and_part_number(client, admin):
    sheets = client.get("/api/admin/sheets", headers=admin).json()
    s = next(x for x in sheets if x["part_no"])
    hit = client.get("/api/admin/sheet-list", headers=admin, params={"part_no": s["part_no"].upper()}).json()
    assert [r["sheet_id"] for r in hit["items"]] == [s["sheet_id"]]
    found = client.get("/api/admin/sheet-list", headers=admin, params={"q": s["sheet_id"][:6]}).json()
    assert any(r["sheet_id"] == s["sheet_id"] for r in found["items"])


# ── Audit rows carry the lot barcode ──────────────────────────────────────────────────────────────

def test_audit_rows_carry_the_lot_barcode(client, admin):
    codes = {l["id"]: l["code"] for l in _ws(client, admin)["lots"]}
    page = client.get("/api/admin/audit-logs/search", headers=admin, params={"page_size": 200}).json()
    with_lot = [i for i in page["items"] if i["batch_id"] in codes]
    assert with_lot, "the test data has audit rows about lots"
    for i in with_lot:
        assert i["lot_number"] == codes[i["batch_id"]]
