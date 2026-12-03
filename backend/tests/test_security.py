"""Security tests: rate limiting, sign-in lockout, client IP, signed uploads, and "every route is protected".

These build a small app from the real routers; every request used here is
refused (401/403/429) before any query runs. Run them on their own with:

    $env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
    python -m pytest backend/tests/test_security.py -v
"""
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-security-tests-0123456789")

# Like every API test here, these need a disposable PostgreSQL database (TAA_TEST_DATABASE_URL): importing the
# app opens a connection, so it must be pointed at the test database BEFORE anything from backend.app is imported.
_TEST_DB = os.getenv("TAA_TEST_DATABASE_URL")
if not _TEST_DB:
    import pytest as _pytest
    _pytest.skip("needs TAA_TEST_DATABASE_URL (a disposable PostgreSQL database)", allow_module_level=True)
os.environ["DATABASE_URL"] = _TEST_DB

import pytest
from fastapi import Depends, FastAPI, WebSocket
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend.app import config, ratelimit
from backend.app.upload_security import (
    detect_image_type, sign_upload_url, verify_upload_signature,
)
from backend.app.routes import (
    admin_routes, auth_routes, batch_routes, notification_routes,
    operator_routes, qr_routes, quota_routes, supervisor_routes, sync_routes,
)

ROUTERS = [auth_routes, admin_routes, operator_routes, supervisor_routes, qr_routes,
           sync_routes, batch_routes, notification_routes, quota_routes]

# The only routes allowed to work without a login token.
PUBLIC = {("POST", "/api/auth/login")}


@pytest.fixture(autouse=True)
def _fresh_counters(monkeypatch):
    ratelimit.reset_for_tests()
    monkeypatch.setattr(config, "RATE_LIMIT_MODE", "enforce")
    yield
    ratelimit.reset_for_tests()


def _app():
    app = FastAPI(dependencies=[Depends(ratelimit.rate_limit_dependency)])
    for module in ROUTERS:
        app.include_router(module.router)
    return app


# --- every route is protected -----------------------------------------------------------------
def test_every_api_route_requires_a_login():
    """Fails if someone adds an API route that works without a token."""
    client = TestClient(_app(), raise_server_exceptions=False)
    unprotected = []
    for route in _app().routes:
        if not isinstance(route, APIRoute):
            continue
        for method in route.methods - {"HEAD", "OPTIONS"}:
            if (method, route.path) in PUBLIC:
                continue
            path = route.path.replace("{code:path}", "x")
            for part in ["{batch_id}", "{user_id}", "{sheet_id}", "{column_key}"]:
                path = path.replace(part, "1")
            r = client.request(method, path)
            if r.status_code != 401:
                unprotected.append((method, route.path, r.status_code))
    assert not unprotected, f"routes reachable without a token: {unprotected}"


def test_qr_codes_endpoint_needs_login():
    r = TestClient(_app(), raise_server_exceptions=False).get("/api/qr/codes/SH-1")
    assert r.status_code == 401


def test_global_limiter_does_not_break_websocket_routes():
    """The limiter sits on the whole app, so it must accept WebSocket connections too."""
    app = FastAPI(dependencies=[Depends(ratelimit.rate_limit_dependency)])

    @app.websocket("/ws/echo")
    async def echo(ws: WebSocket):
        await ws.accept()
        await ws.send_text("hello")
        await ws.close()

    with TestClient(app).websocket_connect("/ws/echo") as ws:
        assert ws.receive_text() == "hello"


# --- sliding window ----------------------------------------------------------------------------
def test_window_allows_up_to_limit_then_blocks_then_resets():
    w = ratelimit._Windows()
    for i in range(3):
        allowed, _, _ = w.hit("k", [(3, 60)], now=100.0 + i)
        assert allowed
    allowed, remaining, retry = w.hit("k", [(3, 60)], now=103.0)
    assert not allowed and remaining == 0 and retry >= 1
    assert w.hit("k", [(3, 60)], now=161.0)[0]          # the window slid past the first hits


def test_burst_rule_blocks_even_when_per_minute_is_fine():
    w = ratelimit._Windows()
    rules = [(60, 60), (10, 1)]
    results = [w.hit("scan", rules, now=50.0)[0] for _ in range(12)]
    assert results[:10] == [True] * 10 and results[10:] == [False, False]


def test_different_keys_do_not_share_a_counter():
    w = ratelimit._Windows()
    for _ in range(3):
        w.hit("u:a", [(3, 60)], now=10.0)
    assert not w.hit("u:a", [(3, 60)], now=10.0)[0]
    assert w.hit("u:b", [(3, 60)], now=10.0)[0]


def test_blocked_requests_are_not_counted_so_waiting_works():
    w = ratelimit._Windows()
    w.hit("k", [(1, 10)], now=0.0)
    for _ in range(50):
        w.hit("k", [(1, 10)], now=5.0)                   # hammering while blocked
    assert w.hit("k", [(1, 10)], now=10.5)[0]            # frees up on schedule


# --- the global dependency ---------------------------------------------------------------------
def test_anonymous_requests_get_429_with_retry_after(monkeypatch):
    monkeypatch.setitem(ratelimit.GROUPS, "anonymous", [(3, 60)])
    client = TestClient(_app(), raise_server_exceptions=False)
    codes = [client.get("/api/notifications").status_code for _ in range(5)]
    assert codes[:3] == [401, 401, 401] and codes[3:] == [429, 429]
    r = client.get("/api/notifications")
    assert r.headers["Retry-After"].isdigit()


def test_log_mode_never_blocks(monkeypatch):
    monkeypatch.setattr(config, "RATE_LIMIT_MODE", "log")
    monkeypatch.setitem(ratelimit.GROUPS, "anonymous", [(2, 60)])
    monkeypatch.setattr(ratelimit, "_report", lambda *a, **k: None)   # no database in these tests
    client = TestClient(_app(), raise_server_exceptions=False)
    assert {client.get("/api/notifications").status_code for _ in range(6)} == {401}


def test_route_groups_pick_the_right_limit():
    assert ratelimit.group_for("GET", "/api/qr/resolve/{code:path}") == "scan"
    assert ratelimit.group_for("PATCH", "/api/batches/{batch_id}/cell") == "cell"
    assert ratelimit.group_for("POST", "/api/batches/{batch_id}/attachments") == "upload"
    assert ratelimit.group_for("POST", "/api/admin/users") == "admin_write"
    assert ratelimit.group_for("GET", "/api/batches") == "reads"
    assert ratelimit.group_for("POST", "/api/something/new") == "writes"   # new routes are covered too


def test_temporary_ip_block_never_locks_out_signed_in_users(monkeypatch):
    """A bot (or runaway script) on a shared factory address must not block the signed-in people beside it."""
    from backend.app.auth import create_access_token
    app = FastAPI(dependencies=[Depends(ratelimit.rate_limit_dependency)])

    @app.get("/api/ping")
    def ping():
        return {"ok": True}

    client = TestClient(app)
    monkeypatch.setitem(ratelimit._ip_blocked_until, "testclient", time.monotonic() + 600)
    assert client.get("/api/ping").status_code == 429                      # an anonymous caller from that address
    token = create_access_token({"sub": "someone"})
    assert client.get("/api/ping", headers={"Authorization": f"Bearer {token}"}).status_code == 200


def test_a_signed_in_user_going_over_their_limit_does_not_count_toward_an_ip_block(monkeypatch):
    from backend.app.auth import create_access_token
    app = FastAPI(dependencies=[Depends(ratelimit.rate_limit_dependency)])

    @app.get("/api/ping")
    def ping():
        return {"ok": True}

    monkeypatch.setitem(ratelimit.GROUPS, "reads", [(1, 60)])
    client = TestClient(app)
    h = {"Authorization": "Bearer " + create_access_token({"sub": "busy-user"})}
    codes = [client.get("/api/ping", headers=h).status_code for _ in range(40)]
    assert codes[0] == 200 and codes[1:] == [429] * 39
    assert "testclient" not in ratelimit._ip_blocked_until                 # 39 refusals, still no address block
    assert client.get("/api/ping").status_code == 200                      # an anonymous caller is unaffected


# --- sign-in lockout ---------------------------------------------------------------------------
def test_lockout_after_five_failures_and_grows():
    g = ratelimit.LoginGuard()
    for _ in range(4):
        g.failure("Alice", "1.2.3.4", now=0.0)
    assert g.locked_for("alice", "1.2.3.4", now=1.0) == 0
    g.failure("alice", "1.2.3.4", now=1.0)
    first = g.locked_for("alice", "1.2.3.4", now=2.0)
    assert 55 <= first <= 61                               # about 1 minute
    for _ in range(5):
        g.failure("alice", "1.2.3.4", now=100.0)
    second = g.locked_for("alice", "1.2.3.4", now=101.0)
    assert 295 <= second <= 301                            # about 5 minutes


def test_lockout_is_per_address_and_cleared_by_success():
    g = ratelimit.LoginGuard()
    for _ in range(5):
        g.failure("bob", "9.9.9.9", now=0.0)
    assert g.locked_for("bob", "9.9.9.9", now=1.0) > 0
    assert g.locked_for("bob", "8.8.8.8", now=1.0) == 0     # someone else cannot lock Bob out from elsewhere
    g.success("bob", "9.9.9.9")
    assert g.locked_for("bob", "9.9.9.9", now=1.0) == 0


def test_one_address_trying_many_usernames_is_locked():
    g = ratelimit.LoginGuard()
    for i in range(20):
        g.failure(f"user{i}", "7.7.7.7", now=0.0)
    assert g.locked_for("someone-new", "7.7.7.7", now=1.0) > 0


# --- client IP ---------------------------------------------------------------------------------
class _Req:
    def __init__(self, peer, xff=None):
        self.client = type("C", (), {"host": peer})()
        self.headers = {"x-forwarded-for": xff} if xff else {}


def test_forwarded_header_is_ignored_without_trusted_proxy(monkeypatch):
    monkeypatch.setattr(ratelimit, "_TRUSTED_NETS", [])
    assert ratelimit.client_ip(_Req("5.5.5.5", "6.6.6.6")) == "5.5.5.5"


def test_forwarded_header_is_used_only_from_a_trusted_proxy(monkeypatch):
    monkeypatch.setattr(ratelimit, "_TRUSTED_NETS", ratelimit._parse_networks(["10.0.0.0/8"]))
    assert ratelimit.client_ip(_Req("10.0.0.5", "203.0.113.9")) == "203.0.113.9"
    # a client-supplied fake hop in front of the real one does not win
    assert ratelimit.client_ip(_Req("10.0.0.5", "1.1.1.1, 203.0.113.9")) == "203.0.113.9"
    # a request that did not come through the proxy cannot claim an address
    assert ratelimit.client_ip(_Req("198.51.100.4", "1.1.1.1")) == "198.51.100.4"


# --- uploads -----------------------------------------------------------------------------------
def test_image_type_is_detected_from_content_not_name():
    assert detect_image_type(b"\xff\xd8\xff\xe0" + b"0" * 10) == "jpg"
    assert detect_image_type(b"\x89PNG\r\n\x1a\n" + b"0" * 10) == "png"
    assert detect_image_type(b"RIFF\x00\x00\x00\x00WEBPVP8 ") == "webp"
    assert detect_image_type(b"<html><script>alert(1)</script>") is None
    assert detect_image_type(b"MZ\x90\x00") is None


def test_signed_upload_link_roundtrip_expiry_and_tampering(monkeypatch):
    url = sign_upload_url("/uploads/batch_12_ab34cd56ef.jpg")
    name, query = url[len("/uploads/"):].split("?")
    params = dict(p.split("=") for p in query.split("&"))
    assert verify_upload_signature(name, params["exp"], params["sig"])[0]
    assert not verify_upload_signature(name, params["exp"], "0" * 64)[0]               # forged
    assert not verify_upload_signature("batch_13_ab34cd56ef.jpg", params["exp"], params["sig"])[0]  # other file
    assert not verify_upload_signature(name, str(int(time.time()) - 5), params["sig"])[0]          # expired
    assert not verify_upload_signature(name, None, None)[0]                              # anonymous


def test_upload_names_cannot_traverse_or_be_html():
    for bad in ["../secret.jpg", "batch_1_ab34cd56ef.html", "batch_1_zzzzzzzzzz.jpg", "a/b.jpg", "..%2f.jpg"]:
        assert not verify_upload_signature(bad, str(int(time.time()) + 60), "x")[0]
    assert sign_upload_url("/uploads/evil.html") == "/uploads/evil.html"   # never signed


# --- startup guard -----------------------------------------------------------------------------
def test_production_refuses_the_default_secret_key():
    import subprocess
    code = "import backend.app.config"
    env = {**os.environ, "APP_ENV": "production", "SECRET_KEY": "taa_industrial_monochrome_secret_key_2026_x99"}
    r = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True)
    assert r.returncode != 0 and "SECRET_KEY" in r.stderr
    env["SECRET_KEY"] = "x" * 40
    assert subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env).returncode == 0
