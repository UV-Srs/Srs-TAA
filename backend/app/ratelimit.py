"""Rate limiting, sign-in lockout and client-IP detection.

Counters live in this process's memory (the app runs as one uvicorn process). They reset when the app
restarts and are not shared between several processes; if the app is ever scaled out, swap `_Windows`
for a Redis-backed store. Nothing else in this file needs to change.

Two modes (settings.RATE_LIMIT_MODE):
  * "log"     - an over-limit request is recorded in the audit log (RATE_LIMITED) but still served.
  * "enforce" - an over-limit request gets HTTP 429 with Retry-After.
The sign-in lockout is a security control and is enforced in both modes.
"""
import ipaddress
import logging
import os
import threading
import time
from collections import defaultdict, deque
from typing import Deque, Dict, List, Optional, Tuple

import jwt
from fastapi import HTTPException, Request
from starlette.requests import HTTPConnection

from backend.app import config
from backend.app.config import ALGORITHM, SECRET_KEY

logger = logging.getLogger("taa.ratelimit")


# --------------------------------------------------------------------------------------------
# Client IP
# --------------------------------------------------------------------------------------------
def _parse_networks(values: List[str]):
    nets = []
    for v in values:
        try:
            nets.append(ipaddress.ip_network(v, strict=False))
        except ValueError:
            logger.warning("Ignoring invalid TRUSTED_PROXIES entry %r", v)
    return nets


_TRUSTED_NETS = _parse_networks(config.TRUSTED_PROXIES)


def _is_trusted(ip: Optional[str]) -> bool:
    if not ip or not _TRUSTED_NETS:
        return False
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(addr in net for net in _TRUSTED_NETS)


def client_ip(request: Request) -> str:
    """The caller's address. X-Forwarded-For is believed only when the direct peer is a trusted proxy,
    and then the right-most hop that is not itself a trusted proxy is used (a client cannot fake it)."""
    peer = request.client.host if request.client else None
    if _is_trusted(peer):
        fwd = request.headers.get("x-forwarded-for", "")
        hops = [h.strip() for h in fwd.split(",") if h.strip()]
        for hop in reversed(hops):
            if not _is_trusted(hop):
                return hop
        if hops:
            return hops[0]
    return peer or "unknown"


# --------------------------------------------------------------------------------------------
# Sliding-window store
# --------------------------------------------------------------------------------------------
class _Windows:
    """key -> timestamps of recent hits. `hit` is atomic: it records only when every rule allows."""

    def __init__(self):
        self._data: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()
        self._last_cleanup = time.monotonic()

    def hit(self, key: str, rules: List[Tuple[int, int]], now: Optional[float] = None):
        """rules = [(limit, window_seconds), ...]. Returns (allowed, remaining, retry_after_seconds)."""
        now = time.monotonic() if now is None else now
        with self._lock:
            self._cleanup(now)
            allowed, remaining, retry = True, None, 0
            queues = []
            for limit, window in rules:
                q = self._data[f"{key}|{window}"]
                while q and q[0] <= now - window:
                    q.popleft()
                queues.append(q)
                left = limit - len(q)
                if left <= 0:
                    allowed = False
                    retry = max(retry, int(q[0] + window - now) + 1)
                remaining = left if remaining is None else min(remaining, left)
            if allowed:
                for q in queues:
                    q.append(now)
                remaining = (remaining or 1) - 1
            return allowed, max(remaining or 0, 0), retry

    def _cleanup(self, now: float):
        if now - self._last_cleanup < 60:
            return
        self._last_cleanup = now
        for k in [k for k, q in self._data.items() if not q or q[-1] <= now - 86400]:
            self._data.pop(k, None)


_windows = _Windows()


# --------------------------------------------------------------------------------------------
# Limits per route group: [(max requests, per seconds), ...]
# --------------------------------------------------------------------------------------------
GROUPS: Dict[str, List[Tuple[int, int]]] = {
    "anonymous": [(120, 60)],                 # no valid token (per IP); the sign-in lockout is the real guard
    "reads": [(300, 60)],
    "writes": [(120, 60)],
    "scan": [(60, 60), (10, 1)],              # /qr/resolve: 60/min, burst of 10 per second
    "pending_scan": [(60, 60)],
    "cell": [(300, 60)],                      # saving readings
    "submit": [(20, 60)],                     # submit / review / sign
    "upload": [(20, 60), (200, 86400)],
    "export": [(10, 60)],
    "admin_write": [(30, 60)],
    "sync": [(10, 60)],
}
IP_CEILING = [(int(os.getenv("RATE_LIMIT_IP_PER_MIN", 3000)), 60)]  # whole address, see README

# (HTTP method, route path template) -> group. Anything not listed uses reads (GET) or writes.
ROUTE_GROUPS: Dict[Tuple[str, str], str] = {
    ("GET", "/api/qr/resolve/{code:path}"): "scan",
    ("GET", "/api/qr/pending-scan"): "pending_scan",
    ("PATCH", "/api/batches/{batch_id}/cell"): "cell",
    ("POST", "/api/batches/{batch_id}/attachments"): "upload",
    ("POST", "/api/operator/batches/{batch_id}/submit"): "submit",
    ("POST", "/api/supervisor/batches/{batch_id}/review"): "submit",
    ("POST", "/api/supervisor/lots/{batch_id}/sign"): "submit",
    ("GET", "/api/supervisor/lots/{batch_id}/report.pdf"): "export",
    ("GET", "/api/admin/export-csv"): "export",
    ("GET", "/api/admin/batches/{batch_id}/export"): "export",
    ("GET", "/api/admin/audit-logs/export"): "export",
    ("POST", "/api/sync/offline-queue"): "sync",
}


def group_for(method: str, path_template: str) -> str:
    g = ROUTE_GROUPS.get((method, path_template))
    if g:
        return g
    if path_template.startswith("/api/admin/") and method != "GET":
        return "admin_write"
    return "reads" if method in ("GET", "HEAD", "OPTIONS") else "writes"


def _token_user(request: Request) -> Optional[str]:
    """Username from a valid bearer token, decoded without touching the database."""
    auth = request.headers.get("authorization", "")
    if not auth.lower().startswith("bearer "):
        return None
    try:
        payload = jwt.decode(auth[7:].strip(), SECRET_KEY, algorithms=[ALGORITHM])
    except Exception:
        return None
    sub = payload.get("sub")
    return str(sub).lower() if sub else None


# --------------------------------------------------------------------------------------------
# Violations: audit log (throttled), temporary IP block
# --------------------------------------------------------------------------------------------
_report_lock = threading.Lock()
_last_report: Dict[str, float] = {}
_ip_strikes: Dict[str, Deque[float]] = defaultdict(deque)
_ip_blocked_until: Dict[str, float] = {}
STRIKES_BEFORE_BLOCK = 30     # over-limit hits from one address within 10 minutes ...
BLOCK_SECONDS = 3600          # ... earns a one-hour block


def _report(request: Request, group: str, key: str, ip: str, blocked: bool, user: Optional[str]):
    """Write one RATE_LIMITED audit row per key per minute (so the log cannot be flooded)."""
    now = time.monotonic()
    with _report_lock:
        if now - _last_report.get(key, -1e9) < 60:
            return
        _last_report[key] = now
        if len(_last_report) > 5000:
            for k in [k for k, t in _last_report.items() if now - t > 3600]:
                _last_report.pop(k, None)
    try:
        from backend.app.database import SessionLocal
        from backend.app.audit import log_audit
        from backend.app.models import User
        db = SessionLocal()
        try:
            u = db.query(User).filter(User.username == user).first() if user else None
            log_audit(
                db=db, user_id=u.user_id if u else None, role=u.role if u else None,
                action_type="RATE_LIMITED",
                details={"group": group, "method": request.scope.get("method"), "path": request.url.path[:200],
                         "ip": ip, "blocked": blocked, "mode": config.RATE_LIMIT_MODE},
            )
        finally:
            db.close()
    except Exception as exc:  # never let logging break a request
        logger.warning("could not record RATE_LIMITED: %s", exc)


def _record_strike(ip: str) -> None:
    now = time.monotonic()
    with _report_lock:
        q = _ip_strikes[ip]
        q.append(now)
        while q and q[0] <= now - 600:
            q.popleft()
        if len(q) >= STRIKES_BEFORE_BLOCK and config.RATE_LIMIT_MODE == "enforce":
            _ip_blocked_until[ip] = now + BLOCK_SECONDS
            q.clear()


def _too_many(retry_after: int, message: str):
    retry_after = max(int(retry_after), 1)
    return HTTPException(
        status_code=429,
        detail=message,
        headers={"Retry-After": str(retry_after)},
    )


# --------------------------------------------------------------------------------------------
# The global dependency (added once in main.py, so every route is covered, including new ones)
# --------------------------------------------------------------------------------------------
async def rate_limit_dependency(request: HTTPConnection):
    # HTTPConnection (not Request) so the same dependency can sit on the whole app, WebSocket route included.
    # The live-update socket has its own connection and message caps in main.py.
    if request.scope.get("type") != "http":
        return
    route = request.scope.get("route")
    template = getattr(route, "path", request.url.path)
    ip = getattr(request.state, "client_ip", None) or client_ip(request)
    user = _token_user(request)

    # The web app's own files (anything outside /api and /uploads) are covered by the address ceiling only.
    path = request.url.path
    if not (path.startswith("/api/") or path.startswith("/uploads/")):
        return

    # Temporary block for addresses that kept hitting limits. It applies only to requests WITHOUT a valid
    # login: a factory often shares one address, and a bot or runaway script there must not lock out the
    # signed-in people beside it. A signed-in user is limited by their own per-user counters instead.
    if not user:
        until = _ip_blocked_until.get(ip)
        if until:
            if until > time.monotonic():
                raise _too_many(until - time.monotonic(), "Too many requests. Try again later.")
            _ip_blocked_until.pop(ip, None)

    if user:
        group = group_for(request.scope.get("method", "GET"), template)
        key = f"u:{user}:{group}"
    else:
        group = "anonymous"
        key = f"ip:{ip}:anonymous"

    rules = GROUPS[group]
    allowed, remaining, retry = _windows.hit(key, rules)
    # Rate-limit headers are attached by the middleware in main.py from request.state.
    request.state.rate_headers = {
        "X-RateLimit-Limit": str(rules[0][0]),
        "X-RateLimit-Remaining": str(remaining),
    }
    if allowed:
        return
    if not user:
        _record_strike(ip)
    blocked = config.RATE_LIMIT_MODE == "enforce"
    _report(request, group, key, ip, blocked, user)
    if blocked:
        raise _too_many(retry, f"Too many requests. Try again in {max(retry, 1)} seconds.")


def ip_ceiling_exceeded(ip: str) -> int:
    """Seconds to wait when this whole address is over the ceiling (0 = fine). Enforce mode only."""
    allowed, _, retry = _windows.hit(f"ip:{ip}:ceiling", IP_CEILING)
    if allowed or config.RATE_LIMIT_MODE != "enforce":
        return 0
    return retry


# --------------------------------------------------------------------------------------------
# Sign-in lockout (enforced in both modes)
# --------------------------------------------------------------------------------------------
LOGIN_MAX_FAILS = 5
LOGIN_IP_MAX_FAILS = 20
LOGIN_WINDOW = 15 * 60
LOGIN_LOCKS = [60, 300, 900]   # 1 min, 5 min, 15 min, growing with each repeat


class LoginGuard:
    def __init__(self):
        self._lock = threading.Lock()
        self._fails: Dict[str, Deque[float]] = defaultdict(deque)
        self._level: Dict[str, int] = defaultdict(int)
        self._locked_until: Dict[str, float] = {}

    @staticmethod
    def _keys(username: str, ip: str):
        return f"{(username or '').strip().lower()[:100]}|{ip}", f"ip|{ip}"

    def locked_for(self, username: str, ip: str, now: Optional[float] = None) -> int:
        """Seconds still locked out (0 = may try)."""
        now = time.monotonic() if now is None else now
        with self._lock:
            wait = 0
            for k in self._keys(username, ip):
                until = self._locked_until.get(k)
                if until and until > now:
                    wait = max(wait, int(until - now) + 1)
                elif until:
                    self._locked_until.pop(k, None)
            return wait

    def failure(self, username: str, ip: str, now: Optional[float] = None) -> None:
        now = time.monotonic() if now is None else now
        user_key, ip_key = self._keys(username, ip)
        with self._lock:
            for k, limit in ((user_key, LOGIN_MAX_FAILS), (ip_key, LOGIN_IP_MAX_FAILS)):
                q = self._fails[k]
                q.append(now)
                while q and q[0] <= now - LOGIN_WINDOW:
                    q.popleft()
                if len(q) >= limit:
                    lvl = self._level[k]
                    self._locked_until[k] = now + LOGIN_LOCKS[min(lvl, len(LOGIN_LOCKS) - 1)]
                    self._level[k] = lvl + 1
                    q.clear()
            if len(self._fails) > 20000:
                self._fails.clear()

    def success(self, username: str, ip: str) -> None:
        user_key, _ = self._keys(username, ip)
        with self._lock:
            self._fails.pop(user_key, None)
            self._level.pop(user_key, None)
            self._locked_until.pop(user_key, None)

    def reset_all(self) -> None:
        with self._lock:
            self._fails.clear()
            self._level.clear()
            self._locked_until.clear()


login_guard = LoginGuard()


def lockout_error(wait: int) -> HTTPException:
    minutes = max((wait + 59) // 60, 1)
    return _too_many(wait, f"Too many failed sign-in attempts. Try again in {minutes} minute{'s' if minutes != 1 else ''}.")


def reset_for_tests() -> None:
    """Forget every counter (used by the test suite)."""
    global _windows
    _windows = _Windows()
    _ip_strikes.clear()
    _ip_blocked_until.clear()
    _last_report.clear()
    login_guard.reset_all()
