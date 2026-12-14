import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent

# Load environment variables from backend/.env or root .env
load_dotenv(BASE_DIR / ".env")
load_dotenv(BASE_DIR.parent / ".env")

UPLOAD_DIR = BASE_DIR / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

# PostgreSQL Database Configuration
DB_USER = os.getenv("DB_USER", "taa_user")
DB_PASSWORD = os.getenv("DB_PASSWORD") or ""
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "taa_inspection")

raw_db_url = os.getenv("DATABASE_URL")

if raw_db_url:
    DATABASE_URL = raw_db_url
else:
    if not DB_PASSWORD:
        raise RuntimeError(
            "DB_PASSWORD is not set. Set it in the environment or in your .env file before starting the app."
        )
    DATABASE_URL = f"postgresql+psycopg2://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{DB_NAME}"

# --- Security settings (all from the environment; see "Production security" in README.md) ---
APP_ENV = os.getenv("APP_ENV", "development").strip().lower()
IS_PRODUCTION = APP_ENV == "production"

_DEFAULT_SECRET_KEY = "taa_industrial_monochrome_secret_key_2026_x99"  # the old public fallback
SECRET_KEY = os.getenv("SECRET_KEY", _DEFAULT_SECRET_KEY)
if IS_PRODUCTION and (SECRET_KEY == _DEFAULT_SECRET_KEY or len(SECRET_KEY) < 32):
    # Anyone who has read the source could forge an admin token with the default key.
    raise RuntimeError(
        "SECRET_KEY is missing, too short or still the built-in default. In production set a random "
        "SECRET_KEY of at least 32 characters (for example: python -c \"import secrets; print(secrets.token_urlsafe(48))\")."
    )

ALGORITHM = os.getenv("ALGORITHM", "HS256")
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", 60 * 24))  # 1 day default


def _csv(name: str) -> list:
    return [v.strip() for v in os.getenv(name, "").split(",") if v.strip()]


# Addresses of the reverse proxy / load balancer. X-Forwarded-For is trusted ONLY from these;
# empty (the default) means the header is ignored and the socket address is used.
TRUSTED_PROXIES = _csv("TRUSTED_PROXIES")
# Browser origins allowed to call the API from another site. Empty = same-origin only.
CORS_ORIGINS = _csv("CORS_ORIGINS")
# Interactive API docs list every endpoint, so they are off in production unless asked for.
ENABLE_DOCS = os.getenv("ENABLE_DOCS", "false" if IS_PRODUCTION else "true").strip().lower() == "true"

# "log" records would-be blocks without blocking; "enforce" returns 429. Start in log, then enforce.
RATE_LIMIT_MODE = os.getenv("RATE_LIMIT_MODE", "log").strip().lower()
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", 10))
MAX_BODY_BYTES = int(os.getenv("MAX_BODY_KB", 1024)) * 1024  # non-upload request bodies
UPLOAD_URL_TTL_SECONDS = int(os.getenv("UPLOAD_URL_TTL_SECONDS", 600))
WS_MAX_CONNECTIONS_PER_USER = int(os.getenv("WS_MAX_CONNECTIONS_PER_USER", 5))

# Daily lot quota (a business rule, separate from the rate limits): how many different lots one user may
# open (operators, supervisors) or create (admins) per day. The day resets at midnight India time.
LOT_SCAN_LIMIT = int(os.getenv("LOT_SCAN_LIMIT", 50))
LOT_CREATE_LIMIT = int(os.getenv("LOT_CREATE_LIMIT", 50))


# --- Rate limits (all tunable from the environment; the values below are the defaults) ---
def _int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    try:
        return int(raw) if raw else default
    except ValueError:
        raise RuntimeError(f"{name} must be a whole number, got {raw!r}")


def _rules(name: str, default: str) -> list:
    """'60/60,10/1' -> [(60, 60), (10, 1)]: max requests / per seconds, every pair must hold."""
    raw = os.getenv(name, "").strip() or default
    try:
        rules = [(int(a), int(b)) for a, b in (p.strip().split("/") for p in raw.split(","))]
        if not rules or any(n < 1 or s < 1 for n, s in rules):
            raise ValueError
        return rules
    except ValueError:
        raise RuntimeError(f"{name} must look like '60/60' or '60/60,10/1' (requests/seconds), got {raw!r}")


RATE_LIMIT_ENABLED = os.getenv("RATE_LIMIT_ENABLED", "true").strip().lower() != "false"
RATE_LIMIT_IP_PER_MIN = _int("RATE_LIMIT_IP_PER_MIN", 3000)
# Per route group, per user (per address for visitors without a login): RATE_LIMIT_<GROUP>=requests/seconds[,...]
DEFAULT_RATE_LIMITS = {
    "anonymous": "120/60",         # no valid token (per address); the sign-in lockout is the real guard
    "reads": "300/60",
    "writes": "120/60",
    "scan": "60/60,10/1",          # /qr/resolve: 60 a minute, burst of 10 a second
    "pending_scan": "60/60",
    "cell": "300/60",              # saving readings
    "submit": "20/60",             # submit / review / sign
    "upload": "20/60,200/86400",
    "export": "10/60",
    "admin_write": "30/60",
    "sync": "10/60",
}
RATE_LIMITS = {g: _rules(f"RATE_LIMIT_{g.upper()}", d) for g, d in DEFAULT_RATE_LIMITS.items()}

# Sign-in lockout: failures per username+address / per address inside the window, then locks that grow.
LOGIN_MAX_FAILS = _int("LOGIN_MAX_FAILS", 5)
LOGIN_IP_MAX_FAILS = _int("LOGIN_IP_MAX_FAILS", 20)
LOGIN_WINDOW_SECONDS = _int("LOGIN_WINDOW_SECONDS", 15 * 60)
LOGIN_LOCK_SECONDS = [int(v) for v in os.getenv("LOGIN_LOCK_SECONDS", "60,300,900").split(",") if v.strip()]
FAILED_LOGIN_ALERT_AFTER = _int("FAILED_LOGIN_ALERT_AFTER", 5)   # admins are alerted after this many failures
# Temporary block of a visitor address: this many over-limit hits in 10 minutes earns it.
RATE_LIMIT_STRIKES_BEFORE_BLOCK = _int("RATE_LIMIT_STRIKES_BEFORE_BLOCK", 30)
RATE_LIMIT_BLOCK_SECONDS = _int("RATE_LIMIT_BLOCK_SECONDS", 3600)
