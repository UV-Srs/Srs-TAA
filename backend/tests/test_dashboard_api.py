"""
Dashboard endpoints (GET /api/dashboard/...): who may call them, date checks, and that every section
returns exactly what the dashboard used to work out in the browser.

`browser_view` below is a line-by-line copy of the old browser calculation (AdminDashboard.tsx "view",
rules.ts stats/spotsOf), run on the supervisor workspace, which is the data the browser used. It is kept
independent of backend/app/dashboard.py on purpose, so the two can be compared.

Same rules as the other API tests: they only run against a disposable PostgreSQL database
(TAA_TEST_DATABASE_URL), see conftest.py.
"""
from datetime import datetime, timedelta, timezone

import pytest

IST = timezone(timedelta(hours=5, minutes=30))
SECTIONS = ["kpis", "items-per-day", "failed-checks", "pipeline", "decisions", "attention", "operators", "supervisors"]


def _ms(iso):
    if not iso:
        return None
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000


def _period(date_from, date_to):
    today = datetime.now(IST).date().isoformat()
    f = date_from or ("" if date_to else today)
    t = date_to or ("" if date_from else today)
    fm = datetime.fromisoformat(f"{f}T00:00:00").replace(tzinfo=IST).timestamp() * 1000 if f else float("-inf")
    tm = datetime.fromisoformat(f"{t}T23:59:59.999").replace(tzinfo=IST).timestamp() * 1000 if t else float("inf")
    return lambda d: d is not None and fm <= d <= tm


def _bad(p):
    return bool(p) and p["r"] == "NG"


def _st_bad(p, v):
    if v is None or p["min"] is None or p["max"] is None:
        return False
    return v < p["min"] - 1e-9 or v > p["max"] + 1e-9


def _oos(ws, l):
    params = ws["templates"][l["sheetId"]]["params"] if l["sheetId"] in ws["templates"] else []
    n = sum(1 for p in params for v in (l["dims"].get(p["id"]) or []) if _st_bad(p, v))
    for sp in (l.get("spot") or {}).values():
        for p in params:
            v = ((sp or {}).get("dims") or {}).get(p["id"])
            if v is not None and _st_bad(p, float(v)):
                n += 1
    return n


def _spots(l):
    return [k for k in (l.get("spot") or {}) if k.lstrip("-").isdigit()]


def browser_view(ws, date_from=None, date_to=None):
    in_p = _period(date_from, date_to)
    all_lots = ws["lots"]
    lots = [l for l in all_lots if l["op"] and in_p(_ms(l["op"]["at"]))]
    ng = lambda l: sum(1 for p in l["parts"] if _bad(p))
    done = [l for l in all_lots if l["status"] == "completed" and l["sup"] and in_p(_ms(l["sup"]["at"]))]
    wait = sorted([l for l in all_lots if l["status"] == "supervisor"], key=lambda l: _ms(l["ts"]) or 0)
    insp = [l for l in all_lots if l["status"] == "operator"]

    by_day = {}
    for l in lots:
        d = datetime.fromtimestamp(_ms(l["op"]["at"]) / 1000, IST).date().isoformat()
        o = by_day.setdefault(d, {"items": 0, "bad": 0, "lots": 0})
        o["items"] += l["qty"]; o["bad"] += ng(l); o["lots"] += 1
    days = [{"day": k, **by_day[k]} for k in sorted(by_day)[-10:]]

    pipe = [{"key": k, "count": sum(1 for l in all_lots if l["status"] == k)}
            for k in ("operator", "supervisor", "onhold", "completed")]

    rev = [l for l in all_lots if l["sup"] and l["status"] in ("completed", "onhold") and in_p(_ms(l["sup"]["at"]))]
    dec = lambda ls, v: sum(1 for l in ls for p in l["parts"] if _bad(p) and p.get("disp") == v)
    spots = sum(len(_spots(l)) for l in rev)
    spot_ng = sum(1 for l in rev for k in _spots(l) if ((l["spot"].get(k) or {}).get("r") == "NG")) \
        + sum(1 for l in rev for x in (l.get("svd") or {}).values() if (x or {}).get("d") == "Rejected")

    fc = {}
    for l in lots:
        for p in l["parts"]:
            if _bad(p):
                for n in p["ng"]:
                    fc[n["id"]] = fc.get(n["id"], 0) + 1
    top = sorted(fc.items(), key=lambda kv: -kv[1])[:5]

    now = datetime.now(timezone.utc).timestamp() * 1000
    att = []
    for l in wait:
        if now - (_ms(l["ts"]) or 0) > 4 * 3600e3:
            att.append((l["id"], "waiting"))
    for l in all_lots:
        if l["status"] in ("supervisor", "onhold") and _oos(ws, l):
            att.append((l["id"], "out_of_spec"))
    for l in all_lots:
        if l["status"] == "supervisor" and l.get("returnNote"):
            att.append((l["id"], "reopened"))

    users = sorted(ws["users"], key=lambda u: u["id"])
    op_rows = []
    for u in (u for u in users if u["role"] == "operator"):
        ls = [l for l in lots if ((l["op"] or {}).get("by") or {}).get("id") == u["id"]]
        its = sum(l["qty"] for l in ls)
        b = sum(ng(l) for l in ls)
        cur = next((l for l in all_lots if l["status"] == "operator" and (l.get("opBy") or {}).get("id") == u["id"]), None)
        op_rows.append({"id": u["id"], "lots": len(ls), "items": its, "bad": b, "rate": (b / its * 100) if its else 0,
                        "current": {"done": sum(1 for p in cur["parts"] if p), "qty": cur["qty"]} if cur else None})
    sup_rows = []
    for u in (u for u in users if u["role"] == "supervisor"):
        ls = [l for l in rev if ((l["sup"] or {}).get("by") or {}).get("id") == u["id"]]
        sup_rows.append({"id": u["id"], "lots": len(ls), "approved": dec(ls, "Approved"), "rejected": dec(ls, "Rejected"),
                         "out_of_spec": sum(_oos(ws, l) for l in ls)})

    return {
        "kpis": {"lots_inspected": len(lots), "being_inspected": len(insp), "part_items": sum(l["qty"] for l in lots),
                 "bad_parts": sum(ng(l) for l in lots), "lots_completed": len(done), "on_hold": len(rev) - len(done),
                 "spot_checks": spots, "waiting": len(wait),
                 "oldest_wait_ts": wait[0]["ts"] if wait else None},
        "items-per-day": days,
        "failed-checks": [{"id": k, "count": n} for k, n in top],
        "pipeline": pipe,
        "decisions": {"approved": dec(rev, "Approved"), "rejected": dec(rev, "Rejected"),
                      "spot_checks": spots, "problems_found": spot_ng},
        "attention": att,
        "operators": op_rows,
        "supervisors": sup_rows,
    }


def _get(client, h, section, **params):
    r = client.get(f"/api/dashboard/{section}", headers=h, params=params)
    assert r.status_code == 200, (section, r.text)
    return r.json()


def test_dashboard_is_for_admin_and_super_admin(client, admin, super_admin, operator, supervisor):
    for s in SECTIONS:
        assert client.get(f"/api/dashboard/{s}", headers=admin).status_code == 200, s
        assert client.get(f"/api/dashboard/{s}", headers=super_admin).status_code == 200, s
        for h in (operator, supervisor):
            assert client.get(f"/api/dashboard/{s}", headers=h).status_code == 403, s


def test_bad_dates_are_refused(client, admin):
    assert client.get("/api/dashboard/kpis", headers=admin, params={"from": "12-01-2026"}).status_code == 422
    assert client.get("/api/dashboard/kpis", headers=admin, params={"from": "2026-02-30"}).status_code == 422
    assert client.get("/api/dashboard/kpis", headers=admin,
                      params={"from": "2026-12-10", "to": "2026-12-01"}).status_code == 422


@pytest.mark.parametrize("date_from,date_to", [
    (None, None),                       # today
    ("2000-01-01", "2999-12-31"),       # everything
    ("2000-01-01", None),               # open end
    (None, "2000-01-01"),               # nothing
])
def test_every_section_matches_the_old_browser_calculation(client, admin, date_from, date_to):
    ws = client.get("/api/supervisor/workspace", headers=admin).json()
    want = browser_view(ws, date_from, date_to)
    params = {k: v for k, v in (("from", date_from), ("to", date_to)) if v}

    assert _get(client, admin, "kpis", **params) == want["kpis"]

    assert _get(client, admin, "items-per-day", **params) == want["items-per-day"]
    assert [{"id": r["id"], "count": r["count"]} for r in _get(client, admin, "failed-checks", **params)] == want["failed-checks"]
    assert [{"key": r["key"], "count": r["count"]} for r in _get(client, admin, "pipeline")] == want["pipeline"]
    assert _get(client, admin, "decisions", **params) == want["decisions"]

    att = _get(client, admin, "attention", page_size=100)
    assert att["total"] == len(want["attention"])
    assert [(r["id"], r["kind"]) for r in att["items"]] == want["attention"][:100]

    ops = _get(client, admin, "operators", **params)
    assert [{k2: r[k2] for k2 in ("id", "lots", "items", "bad", "rate", "current")} for r in ops] == want["operators"]
    sups = _get(client, admin, "supervisors", **params)
    assert [{k2: r[k2] for k2 in ("id", "lots", "approved", "rejected", "out_of_spec")} for r in sups] == want["supervisors"]


def test_attention_pages(client, admin):
    full = _get(client, admin, "attention", page_size=100)
    if full["total"] < 2:
        pytest.skip("needs at least two rows to page")
    p1 = _get(client, admin, "attention", page=1, page_size=1)
    p2 = _get(client, admin, "attention", page=2, page_size=1)
    assert p1["total"] == p2["total"] == full["total"]
    assert [p1["items"][0], p2["items"][0]] == full["items"][:2]


def test_limit_on_team_cards(client, admin):
    assert len(_get(client, admin, "operators", limit=1)) <= 1
    assert len(_get(client, admin, "supervisors", limit=1)) <= 1
