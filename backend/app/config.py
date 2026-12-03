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
DB_USER = os.getenv("DB_USER", "postgres")
DB_PASSWORD = os.getenv("DB_PASSWORD", "postgres")
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "TAA")

raw_db_url = os.getenv("DATABASE_URL")

if raw_db_url:
    DATABASE_URL = raw_db_url
else:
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
LOT_SCAN_LIMIT = int(os.getenv("LOT_SCAN_LIMIT", 2))
LOT_CREATE_LIMIT = int(os.getenv("LOT_CREATE_LIMIT", 2))
