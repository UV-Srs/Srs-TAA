import os
import asyncio
import time
from pathlib import Path
from contextlib import asynccontextmanager
import jwt as _jwt
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Query, Request, Depends, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

from backend.app.config import (
    UPLOAD_DIR, BASE_DIR, SECRET_KEY, ALGORITHM, CORS_ORIGINS, ENABLE_DOCS, IS_PRODUCTION,
    MAX_BODY_BYTES, MAX_UPLOAD_MB, WS_MAX_CONNECTIONS_PER_USER,
)
from backend.app.ratelimit import client_ip, ip_ceiling_exceeded, rate_limit_dependency
from backend.app.upload_security import MEDIA_TYPES, verify_upload_signature
from backend.app.database import engine, SessionLocal
from backend.app.migrations_check import verify_database_is_current
from backend.app import models
from backend.app.live_sync import live_manager
from backend.app.notifications import check_overdue_holds
from backend.app.audit import set_request_context

from backend.app.routes import (
    auth_routes,
    admin_routes,
    operator_routes,
    supervisor_routes,
    qr_routes,
    sync_routes,
    batch_routes,
    notification_routes,
    quota_routes,
    lots_routes,
    dashboard_routes,
    supervisor_lists_routes,
    admin_lists_routes,
)

def init_db():
    """Startup no longer creates or alters any table: the schema is owned by Alembic migrations.

    It only VERIFIES that the database is at the migration this code expects (and raises, so the
    app does not start, if not). It never inserts data. See "Database migrations" in README.md.
    """
    revision = verify_database_is_current(engine)
    print(f"[DB] Schema is at migration {revision}")

# Initialize DB synchronously on import
init_db()

def _run_overdue_hold_check():
    db = SessionLocal()
    try:
        check_overdue_holds(db)
    finally:
        db.close()


async def _overdue_hold_loop():
    """Raise overdue-hold alerts on a timer, so reading notifications never writes to the database."""
    while True:
        try:
            await asyncio.to_thread(_run_overdue_hold_check)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # never let one failed check stop the loop
            print(f"[overdue-holds] check failed: {exc}")
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Set running event loop for live WebSocket broadcasts
    loop = asyncio.get_running_loop()
    live_manager.set_event_loop(loop)
    overdue_task = asyncio.create_task(_overdue_hold_loop())
    try:
        yield
    finally:
        overdue_task.cancel()

# Initialize FastAPI application
app = FastAPI(
    title="AI-Smart Scan – Inspection Management System",
    description="IFM Checksheet & Batch Quality Platform (Version 2.0)",
    version="2.0.0",
    lifespan=lifespan,
    # The interactive docs list every endpoint, so they are off in production (ENABLE_DOCS=true to allow).
    docs_url="/docs" if ENABLE_DOCS else None,
    redoc_url="/redoc" if ENABLE_DOCS else None,
    openapi_url="/openapi.json" if ENABLE_DOCS else None,
    # One dependency for every route (and every route added later): the rate limiter.
    dependencies=[Depends(rate_limit_dependency)],
)

@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    """422 with {detail: [{loc, msg, type}]}, the standard shape, minus the echoed request values.

    FastAPI's default body repeats the submitted `input`. For a value such as NaN that makes the
    error response itself fail to serialise (a 500), and for a malformed login it echoes the
    password back. Only the location, message and type are needed to show the error.
    """
    errors = [{"loc": list(e.get("loc", ())), "msg": str(e.get("msg", "")), "type": e.get("type", "value_error")}
              for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": errors})


_UPLOAD_ROUTE_SUFFIX = "/attachments"


@app.middleware("http")
async def request_guard(request: Request, call_next):
    """Per-request guard: real client IP, whole-address ceiling, body size cap, response headers."""
    ip = client_ip(request)
    request.state.client_ip = ip
    set_request_context(ip, request.headers.get("user-agent"))

    wait = ip_ceiling_exceeded(ip)
    if wait:
        return JSONResponse(status_code=429, content={"detail": "Too many requests. Try again later."},
                            headers={"Retry-After": str(wait)})

    # Refuse oversized bodies before reading them. Photo uploads get MAX_UPLOAD_MB, everything else a small cap.
    if request.method in ("POST", "PUT", "PATCH"):
        is_upload = request.url.path.endswith(_UPLOAD_ROUTE_SUFFIX)
        cap = (MAX_UPLOAD_MB * 1024 * 1024 + 64 * 1024) if is_upload else MAX_BODY_BYTES
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > cap:
            return JSONResponse(status_code=413, content={"detail": "Request is too large."})

    response = await call_next(request)

    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(), geolocation=()")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob:; "
        "connect-src 'self' ws: wss:; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "frame-ancestors 'none'",
    )
    if os.getenv("HTTPS_ENABLED", "").strip().lower() in ("1", "true", "yes"):
        response.headers.setdefault("Strict-Transport-Security", "max-age=63072000; includeSubDomains")
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    rate_headers = getattr(request.state, "rate_headers", None)
    if rate_headers:
        for k, v in rate_headers.items():
            response.headers.setdefault(k, v)
    return response


# CORS: only the origins listed in CORS_ORIGINS. Empty (the default) means same-origin only, which is how
# the production build is served. The Vite dev server proxies /api, so development needs no entry either.
if CORS_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
        # Let browser fetch() read the server-provided filename on report downloads.
        expose_headers=["Content-Disposition", "Retry-After"],
    )

# WebSocket Endpoint for Live Real-Time Collaboration
@app.websocket("/ws/live")
async def websocket_live_endpoint(websocket: WebSocket):
    # Accept first so we can send a proper close frame on failure.
    await websocket.accept()
    user_id: int | None = None
    try:
        # The client must send the JWT as the very first text message (within 5 s).
        # This keeps the token out of server logs, proxy access logs, and browser history.
        token = await asyncio.wait_for(websocket.receive_text(), timeout=5.0)
        if not token:
            raise ValueError("no token")
        payload = _jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username = payload.get("sub")
        if not username:
            raise ValueError("no sub")
        db = SessionLocal()
        try:
            user = db.query(models.User).filter(models.User.username == username).first()
            if not user or not user.is_active:
                raise ValueError("invalid user")
            user_id = user.user_id
        finally:
            db.close()
    except Exception:
        await websocket.close(code=4001)
        return

    # One user may hold only a few connections (a browser tab or two, a phone), so nobody can open thousands.
    if live_manager.count_for_user(user_id) >= WS_MAX_CONNECTIONS_PER_USER:
        await websocket.close(code=4008)
        return

    await live_manager.connect(websocket, user_id=user_id)
    last_message = 0.0
    try:
        while True:
            data = await websocket.receive_text()
            # The client only ever sends the text "ping". Anything bigger or more frequent is abuse.
            now = time.monotonic()
            if len(data) > 16 or now - last_message < 0.5:
                await websocket.close(code=1008)
                live_manager.disconnect(websocket)
                return
            last_message = now
            if data == "ping":
                await websocket.send_text('{"type":"pong"}')
    except WebSocketDisconnect:
        live_manager.disconnect(websocket)
    except Exception:
        live_manager.disconnect(websocket)

@app.get("/uploads/{filename}", include_in_schema=False)
def serve_upload(filename: str, exp: str = Query(default=""), sig: str = Query(default="")):
    """Photos are only served through the short-lived signed links the API hands out with each attachment."""
    ok, _reason = verify_upload_signature(filename, exp, sig)
    if not ok:
        raise HTTPException(status_code=403, detail="This link is invalid or has expired.")
    path = Path(UPLOAD_DIR) / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(
        path,
        media_type=MEDIA_TYPES.get(filename.rsplit(".", 1)[-1].lower(), "application/octet-stream"),
        headers={"Cache-Control": "private, max-age=300", "Content-Disposition": "inline"},
    )

# Include Routers
app.include_router(auth_routes.router)
app.include_router(admin_routes.router)
app.include_router(operator_routes.router)
app.include_router(supervisor_routes.router)
app.include_router(qr_routes.router)
app.include_router(sync_routes.router)
app.include_router(batch_routes.router)
app.include_router(notification_routes.router)
app.include_router(quota_routes.router)
app.include_router(lots_routes.router)
app.include_router(dashboard_routes.router)
app.include_router(supervisor_lists_routes.router)
app.include_router(admin_lists_routes.router)

@app.get("/api/health")
def health_check():
    return {
        "status": "healthy",
        "service": "AI-Smart Scan Inspection Management System",
        "version": "2.0.0",
        "theme": "High-Contrast Monochrome"
    }

# Mount Frontend Static Build if present
DIST_DIR = BASE_DIR.parent / "frontend" / "dist"
if (DIST_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(DIST_DIR / "assets")), name="assets")

@app.get("/{full_path:path}")
def serve_frontend(full_path: str):
    # If API, Uploads, or WS route was not matched, return 404 for API
    if full_path.startswith("api/") or full_path.startswith("uploads/") or full_path.startswith("ws/"):
        return JSONResponse(status_code=404, content={"detail": "Not Found"})

    # Real files from the frontend build (the logo / tab icon in public/ end up in the dist root).
    # Without this they fell through to index.html and the logo showed as a broken image.
    if full_path:
        root = DIST_DIR.resolve()
        candidate = (DIST_DIR / full_path).resolve()
        if candidate.is_file() and root in candidate.parents:  # never serve anything outside dist
            return FileResponse(candidate)

    index_file = DIST_DIR / "index.html"
    if index_file.exists():
        return FileResponse(index_file)
    return {
        "app": "AI-Smart Scan – Inspection Management System",
        "version": "2.0.0",
    }
