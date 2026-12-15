# AI-Smart Scan – Inspection Management System (IFM Checksheet & Batch Quality Platform)
**Version:** 2.0 (Development-Ready Blueprint)  
**Authors / Stakeholders:** Yuvraj Singh, Rohit Kumar Sharma, Sheetal Kotha  
**UI & Print Theme:** High-Contrast Monochrome White & Black (`#FFFFFF` pure white surfaces, `#000000` pitch black borders, typography, and controls)

---

## 1. Overview & Architecture

The **AI-Smart Scan – Inspection Management System** digitizes manufacturing **Initial Flow Management (IFM) Control Items Monitoring Checksheets** and batch quality inspections performed on the shop floor.

- **Frontend:** React (Vite + TypeScript + IndexedDB Offline Sync + Tailwind / High-Contrast Monochrome CSS)
- **Backend:** Python (FastAPI + SQLAlchemy + ReportLab + OpenPyXL + python-barcode + qrcode + Pillow)
- **Database:** PostgreSQL (with SQLAlchemy models mirroring Section 7 `DR-001`)
- **Live Sync:** WebSocket channel (`/ws/live`) pushes sheet, batch, cell and scan events to every connected client, with an HTTP polling fallback.
- **TFT Hardware Integration:** Wired (USB HID) and Wireless (Bluetooth/2.4GHz HID) scanner wedge listener, plus HTML5 device camera barcode/QR scanner (`jsqr`, `@zxing/browser`).

The FastAPI server serves both the REST API (`/api/...`) and the compiled React app (`frontend/dist`), so production runs as a **single process on one port**.

### Project Structure

```
Srs-TAA/
├── run.py                    # Entry point – starts uvicorn on HOST:PORT (default 0.0.0.0:8000)
├── Dockerfile                # Multi-stage build: Node builds the frontend, Python runs the app
├── docker-compose.yml        # App + PostgreSQL 16 stack
├── alembic.ini               # Alembic (database migrations) configuration
├── .env.docker.example       # Template for the Docker .env
├── backend/
│   ├── .env.example          # Template for backend/.env (local runs)
│   ├── requirements.txt      # runtime dependencies (requirements-dev.txt adds the test tools)
│   ├── migrations/           # Alembic: env.py and versions/ (0001 = baseline schema, 0002-0011 = later changes)
│   ├── scripts/              # migrate.py, check_schema_drift.py, create_super_admin.py
│   ├── app/
│   │   ├── main.py           # FastAPI app, WebSocket, health check, SPA serving
│   │   ├── config.py         # Reads .env (DB_TYPE, DB_*, SECRET_KEY, ...)
│   │   ├── models.py / schemas.py / database.py
│   │   ├── db_base.py        # the SQLAlchemy Base, free of side effects (used by Alembic)
│   │   ├── migrations_check.py  # read-only schema version / drift checks
│   │   ├── live_sync.py      # WebSocket connection manager
│   │   ├── export_pdf.py / export_excel.py / checksheet_report.py
│   │   └── routes/           # auth, admin, batch, operator, supervisor, qr, sync, notification
│   ├── tests/                # API tests and migration tests (need a disposable test database)
│   └── uploads/              # Photo evidence (created at runtime)
└── frontend/
    ├── package.json
    ├── vite.config.ts        # Dev server on :5173, proxies /api and /uploads to :8000
    └── src/
        ├── api.ts            # API client (JWT auth, authenticated downloads)
        ├── db.ts             # IndexedDB offline store
        ├── liveSync.ts       # WebSocket client
        ├── pages/            # Admin dashboard, sheet builder, checksheet, mobile scanner, ...
        └── components/       # Scanner, modals, sidebar, header, ...
```

---
> Change these passwords before deploying to a shared or production environment.

---

## 3. Quick Start & Execution

### Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| Python | 3.11 – 3.12 recommended (3.11 is used in Docker) | Backend |
| Node.js + npm | 20+ | Building / developing the frontend |
| PostgreSQL | 14+ | Required for database storage |
| Docker Desktop | latest (optional) | Docker deployment |

All commands below are for **Windows PowerShell**, run from the `Srs-TAA` folder. On macOS/Linux use `source .venv/bin/activate` instead of `.\.venv\Scripts\Activate.ps1`.

### Option A – Local Run (single server)

**1. One-time setup**

```powershell
# Backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r backend\requirements.txt

# Configuration
Copy-Item backend\.env.example backend\.env
# Edit backend\.env with your PostgreSQL credentials (see Section 4)

# Create the database tables (new, EMPTY database only - see Section 6)
alembic upgrade head

# Frontend
cd frontend
npm install
npm run build        # produces frontend\dist, which the backend serves
cd ..
```

> If PowerShell blocks `Activate.ps1`, run once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

**2. Start the app**

```powershell
.\.venv\Scripts\Activate.ps1
python run.py
```

Open your browser at: **`http://localhost:8000`**

Phones and tablets on the same network can reach it at `http://<your-PC-IP>:8000` and get the simplified **Mobile Scanner** screen automatically.

### Option B – Development Mode (hot reloading)

Run the backend and the Vite dev server in two terminals.

```powershell
# Terminal 1 – backend API on :8000
.\.venv\Scripts\Activate.ps1
python run.py
```

```powershell
# Terminal 2 – frontend on :5173 (proxies /api and /uploads to :8000)
cd frontend
npm run dev
```

Open: **`http://localhost:5173`**

### Option C – Docker (App + PostgreSQL)

```powershell
Copy-Item .env.docker.example .env
# Edit .env – set a strong DB_PASSWORD and a random SECRET_KEY (both are required)

docker compose up -d --build
```

Open: **`http://localhost:8020`** (change the host port with `APP_PORT` in `.env`).

| Command | Purpose |
|---|---|
| `docker compose logs -f app` | Follow application logs |
| `docker compose ps` | Show container status and health |
| `docker compose down` | Stop the stack (data is kept) |
| `docker compose down -v` | Stop and **delete** the database and uploads volumes |

On start the container runs the database migrations before the app (`backend/scripts/migrate.py`). If they fail, or the database is an existing one that has not been adopted yet (Section 6), the container exits and the app does not start.

PostgreSQL is internal to the compose network (no host port). Database data lives in the `pgdata` volume and photo uploads in the `uploads` volume.

### Running the Pytest Suite

The tests create templates, batches and scratch databases, so they only run against a **disposable** PostgreSQL server that you name explicitly. Without `TAA_TEST_DATABASE_URL` they are skipped, so they can never write into a real database.

```powershell
docker run -d --name taa-test-pg -e POSTGRES_PASSWORD=testpw -e POSTGRES_DB=taa_test -p 55432:5432 postgres:16-alpine
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements-dev.txt
$env:TAA_TEST_DATABASE_URL = "postgresql+psycopg2://postgres:testpw@localhost:55432/taa_test"
python -m pytest backend/tests -v
docker rm -f taa-test-pg
```

### Health Check

`GET /api/health` – used by the Docker `HEALTHCHECK`; handy for confirming the server is up.

---

## 4. Configuration (`backend/.env`)

| Variable | Default | Description |
|---|---|---|
| `DB_TYPE` | `postgresql` | PostgreSQL database type (`postgresql`) |
| `DB_USER` / `DB_PASSWORD` | `postgres` / `postgres` | PostgreSQL credentials |
| `DB_HOST` / `DB_PORT` | `localhost` / `5432` | PostgreSQL server |
| `DB_NAME` | `TAA` | PostgreSQL database name |
| `DATABASE_URL` | – | Optional full connection URL; when set it overrides `DB_TYPE` and the `DB_*` values |
| `SECRET_KEY` | – | JWT signing key – use a long random value in any shared environment |
| `ALGORITHM` | `HS256` | JWT algorithm |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `1440` | Login session length (24 h) |
| `HOST` / `PORT` | `0.0.0.0` / `8000` | Server bind address (environment variables read by `run.py`) |
| `APP_ENV` | `development` | `production` makes the app refuse to start with a weak `SECRET_KEY` and turns the API docs off |
| `TRUSTED_PROXIES` | – | Addresses of your reverse proxy (comma list). `X-Forwarded-For` is believed only from these |
| `CORS_ORIGINS` | – | Other websites allowed to call the API (comma list). Empty = same site only |
| `ENABLE_DOCS` | `false` in production | `true` shows `/docs` and `/openapi.json` |
| `RATE_LIMIT_MODE` | `log` | `log` records over-limit requests; `enforce` blocks them with HTTP 429 |
| `RATE_LIMIT_IP_PER_MIN` | `3000` | Ceiling for one address (an office sharing one IP needs it high) |
| `RATE_LIMIT_ENABLED` | `true` | `false` switches the rate limits off (the sign-in lockout stays on) |
| `RATE_LIMIT_<GROUP>` | see below | Limit per route group, as `requests/seconds`, several allowed: `RATE_LIMIT_SCAN=60/60,10/1`. Groups and defaults: `ANONYMOUS` 120/60, `READS` 300/60, `WRITES` 120/60, `SCAN` 60/60,10/1, `CELL` 300/60, `SUBMIT` 20/60, `UPLOAD` 20/60,200/86400, `EXPORT` 10/60, `ADMIN_WRITE` 30/60, `SYNC` 10/60 |
| `LOGIN_MAX_FAILS` / `LOGIN_IP_MAX_FAILS` | `5` / `20` | Wrong passwords allowed per username+address / per address inside the window |
| `LOGIN_WINDOW_SECONDS` | `900` | The window for the two numbers above (and for the admin alert) |
| `LOGIN_LOCK_SECONDS` | `60,300,900` | Lock time after each repeat lockout (the last value repeats) |
| `FAILED_LOGIN_ALERT_AFTER` | `5` | Admins are alerted after this many failures for one username |
| `RATE_LIMIT_STRIKES_BEFORE_BLOCK` / `RATE_LIMIT_BLOCK_SECONDS` | `30` / `3600` | Over-limit hits in 10 minutes that earn a visitor address a temporary block / how long it lasts |
| `MAX_UPLOAD_MB` / `MAX_BODY_KB` | `10` / `1024` | Largest photo / largest ordinary request body |
| `UPLOAD_URL_TTL_SECONDS` | `600` | How long a photo link stays valid |
| `WS_MAX_CONNECTIONS_PER_USER` | `5` | Live-update connections per user |
| `LOT_SCAN_LIMIT` | `50` | Different lots an operator or supervisor may open (or, for an operator, start) per day. (`LOT_CREATE_LIMIT` is no longer used: the Admin does not create lots.) |

**Using PostgreSQL locally:** create the database first, then set `DB_TYPE=postgresql` and the `DB_*` values.

```powershell
createdb -U postgres taa_inspection
```

Tables are created by migrations (`alembic upgrade head`, see **Section 6**). The application no longer creates or alters tables itself. The application never inserts data, not even users: create the Super Admin yourself with the setup command (it asks for the password):

```bash
python backend/scripts/create_super_admin.py --username superadmin --full-name "Plant Super Admin"
# Docker: docker compose exec app python backend/scripts/create_super_admin.py --username superadmin --full-name "..."
# Make an existing account (e.g. today's admin) the Super Admin instead:
python backend/scripts/create_super_admin.py --username admin --promote
```

There can be only one Super Admin (migration 0011 enforces it); the command refuses to run if one exists. The Super Admin then adds the Admins, Supervisors and Operators from the Team screen.

> **Already have a database with data?** Do not run `alembic upgrade head` on it. Follow *Adopting an existing database* in Section 6 first. The app refuses to start on an unmarked database.

---

## Production security

The API is protected in layers. Put it behind a reverse proxy (see `deploy/nginx.conf.example`) and set:

1. `APP_ENV=production` and a random `SECRET_KEY` of 32+ characters (`python -c "import secrets; print(secrets.token_urlsafe(48))"`). The app will not start otherwise.
2. `TRUSTED_PROXIES` to the proxy's address, so the real client address is used for limits and the audit log. Start the app with `python run.py` (the Docker image does); if you run `uvicorn` yourself add `--no-proxy-headers`, otherwise uvicorn believes `X-Forwarded-For` from 127.0.0.1 on its own.
3. `CORS_ORIGINS` only if another website must call the API.
4. Create the Super Admin with `backend/scripts/create_super_admin.py` (the app creates no accounts), then the Super Admin adds everyone else from the Team screen. Use strong passwords.

**What is enforced**
- Every `/api` route needs a login token except `POST /api/auth/login`. `backend/tests/test_security.py` fails if a new route is added without one.
- Sign-in lockout: 5 wrong passwords in 15 minutes locks that username from that address for 1, then 5, then 15 minutes; 20 failures from one address locks it. Always enforced. An admin can clear all lockouts with `POST /api/admin/security/reset-login-lockouts`, or restart the app.
- Per-user rate limits by route group (scan, saving readings, submit/sign, uploads, exports, admin changes, general reads), and a per-address limit for visitors without a login. Over the limit: HTTP 429 with `Retry-After`. Each one is recorded as `RATE_LIMITED` in the audit log.
- Photos: images only (JPG/PNG/WebP, checked by content), 10 MB maximum, and read back only through short-lived signed links.
- Live-update connections: 5 per user.

**Rolling out the rate limits.** Start with `RATE_LIMIT_MODE=log` for about a week and look at the `RATE_LIMITED` rows in the audit log: those are the requests that would have been blocked. If real users appear there, raise the limit with the matching `RATE_LIMIT_<GROUP>` setting, then set `RATE_LIMIT_MODE=enforce`. Counters are kept in memory, so they reset when the app restarts; if you ever run several app processes, move them to Redis.

**Daily lot quota.** Separate from the rate limits: each operator and supervisor can open `LOT_SCAN_LIMIT` (50) different lots per day; an operator starting a new lot uses one of these slots. A slot is used the first time a user opens a lot that day; opening the same lot again, a scan that finds nothing, and a supervisor viewing a finished lot cost nothing. Admins can open lots freely. The limit is enforced on the server wherever a lot is worked on, not only when it is scanned: saving a reading, uploading a photo, submitting, syncing offline edits and the older supervisor review calls all use a slot the first time they touch a lot the user has never opened (a lot they opened earlier, even on a previous day, is never charged again). Looking at a lot's sheet is free. The day resets at midnight India time. The header shows "Lots opened today 1/50". Going over returns HTTP 403 `LOT_QUOTA_EXCEEDED` and is logged as `QUOTA_EXCEEDED`; usage is kept in the `lot_quota_uses` table (migration 0009, run `alembic upgrade head`). There is no override yet.

## 5. Key Functional Features Implemented

### 1. High-Contrast Monochrome Industrial Design System (Section 2)
- **#FFFFFF Pure White** base canvas and table surfaces.
- **#F4F4F5 Soft Cool Tint** table headers with `1.5px solid #000000` grid borders.
- **Role Field Emphasis:**
  - Assigned to logged-in role: `2.5px solid #000000` border, `#FFFFFF` background, bold black label, and **bold high-contrast tickbox (`☑`)**.
  - Unassigned / other role: `1px solid #D4D4D8` border, `opacity: 0.45` (semi-transparent), locked.
- **Out-of-Tolerance Numeric Cells:** Thick `2px dashed #000000` border with inverted black tag (`OUT OF SPEC`).
- **Rescanned / Saved Read-Only Banner:** Top full-width banner (`#000000` background, `#FFFFFF` text):
  `LOCKED RECORD — READ-ONLY SUMMARY MODE`
- **Responsive Layout:** On tablets and phones the batch queue collapses above the checksheet, secondary table columns (Stage, Method, Owner) fold into the item cell, and touch targets are enlarged.

### 2. User Lifecycle & Audit Trail
- **Roles:** Super Admin (one per installation), Admin, Supervisor, Operator. The Super Admin has the full admin portal and is the only role that can add, edit, activate, deactivate and delete Admin, Supervisor and Operator accounts. Admins see the whole team (including the Admins and the Super Admin) read-only and keep every other admin feature. Nobody can change the Super Admin account from the app.
- **Audit history is kept.** Deactivating (`PATCH /api/admin/users/{id}/deactivate`) or deleting (`DELETE /api/admin/users/{id}`) a user no longer removes their audit rows. The user's name and role are copied onto each row, and the database sets the user link to `NULL` on delete.
- **No secrets in the log.** Passwords, tokens and other sensitive keys are redacted before a row is saved.
- **Events logged:** sign-in, failed sign-in, sign-out, user create/activate/deactivate/delete, batch and review actions, and report/CSV exports. Each row records the IP address and browser. Five failed sign-ins in 15 minutes raise an admin alert.
- **Audit page (Admin and Super Admin):** server-side paging, search, action / role / date filters, a detail view and CSV export (`GET /api/admin/audit-logs/search`, `/actions`, `/export`).

### 2a. Notifications
- The bell (top right) shows recent notifications. **View all notifications** opens a paged Notifications page with type filter, All/Unread and *Mark all read*.
- Read state is kept per user. Notifications have a type and a severity.
- Overdue holds are checked by a background timer (every 60 seconds).

### 3. Checksheet Template Builder & QR Engine
- Reference IFM template pre-loaded: `18351M62Q50-IFM` (*PIPE, PURGE LINE (RH)* for *YTA MC26 Fuel Line*).
- Admin can create blank or custom sheets, configure row modes (`SERIAL_TICKBOX` vs `NUMERIC_SAMPLE`), set numeric min/max tolerances, and generate built-in QR codes (`TAA:SHEET:{id}`) and 1D Code128 barcodes.
- Printable high-contrast label dialog for physical shop-floor placement (Admin Dashboard and Sheet Builder).
- **Part number** and **Part name** are required when creating or editing a template. The part number is exactly 11 letters and digits (e.g. `18569M75T30`, saved in capitals): it is characters 6 to 16 of every lot barcode for that part.
- **Max quantity allowed in lot** is set per template in the Rules section (1 to 100000, default 5000). It is the most parts an operator can enter for a lot.
- **Supervisor spot checks per lot** is set per sheet in the Rules tab (whole number 1 to 100; new sheets default to 5, sheets that existed before migration `0006` keep 3).
- **Lots are created by operators, not the Admin.** Each lot has a 25-character lot barcode: 5 characters + the 11-character part number + 9 characters (e.g. `B4077`**`18569M75T30`**`191126C57`). The first scan of a lot barcode finds the template for the part number and asks the operator for the number of parts in the lot (required, 1 to the template's maximum); the lot is then created with the whole barcode as its lot number, in progress and owned by that operator (`POST /api/batches/start`). Scanning the same barcode again opens that lot. Lot numbers are unique (migration `0012`), so two devices scanning together still create one lot. The Admin lot-creation routes (`POST /api/admin/batches`, `/batches/quick-register`) return 403; the Admin's Lots page is a read-only list.

### 4. TFT Device Scanning & Rescan Rules
- Supports wired USB HID and wireless Bluetooth scanners (instant `< 500 ms` keyboard wedge routing).
- Camera QR / Barcode scanner fallback.
- **FR-021A (Rescan Read-Only Rule):** Once an Operator submits or a Supervisor finalizes a batch, rescanning the QR code opens the sheet strictly in **Read-Only Summary Mode**.

### 5. Mobile Scanner & Live Scan Hand-off
- Phones are detected automatically and get a dedicated **Mobile Scanner** page with camera scanning and a scan history.
- A scan made on the phone is pushed over WebSocket to the same user's desktop session, which opens the matching batch and shows a confirmation toast.
- **Lot barcode for a part with no template:** the operator sees "No template for part … Ask the Admin to create one." A new lot needs the network (the first scan of a lot barcode is checked on the server).

### 6. Operator Full-Sheet Completion Enforcement (FR-025A)
- Operators cannot submit early: all required fields across all stages must be completed before submitting either `Approve` or `Reject`.
- Rejections mandate multi-select identification of failed control items (`FR-027`).

### 7. Supervisor Review & Immutability Locks
- Supervisors cannot edit Operator-saved cells (`HTTP 403 Forbidden` enforced on server).
- Supervisor decision choices:
  - `Approve`: finalizes batch.
  - `Hold Batch`: mandates non-empty validation reason (`FR-036`).
  - `Accept (Override Rejection)`: authorizes engineering concession.
  - `Continue Rejection`: permanently finalizes entire lot as `REJECTED`.
- The review screen has Previous / Next item buttons.
- The operator checksheet has a single **✓ All OK** button; each check can then be set to Not OK. Answers are labelled OK / Not OK (stored as `Pass` / `Fail`).
- **Checks changed by the supervisor:** on the Visual check cards the supervisor can flip any operator answer, in either direction. Each changed card needs its own **remark** (10 to 1000 characters) before the lot can be saved; the box folds into a short note once saved, and flipping the card back to the operator's answer deletes the remark. Approving a bad item reads as **Conditionally OK** (stored decision value stays `Approved`). The report's **Bad part items and supervisor changes** table lists every changed check and every check still Not OK on a decided bad item (marked "kept"), so a Conditionally OK item shows up even when no check was changed.
- The on-screen report, the PDF, the approval record and the audit log list every changed check with the operator's answer, the supervisor's answer, the item's decision and the remark (stored in `supervisor_lot_reviews.check_remarks`).
- **Dimension readings** have two results only: green when within min and max (the limits themselves are in range) and red when below min or above max. There is no "near limit" state.
- **Final bad count** (dashboard, PDF report and on-screen report use one rule): the operator's bad items, minus those the supervisor changed to Approved, plus items the supervisor found bad (minus any then Approved), plus older spot-check problems, never counted twice.
- Operator entries are labelled **Not good items** in the approval records. The admin lot report shows child-part and parent-part dimension tables.
- Admins always open on the Dashboard. On a phone, admins get the normal admin UI (scan from the Scan tab); the full-screen scanner is only for an operator who chooses "phone as scanner".

### 8. Factory Wi-Fi Resilience (FR-041A)
- Continuous IndexedDB persistence on every tickbox and numeric cell input.
- Offline banner (`OFFLINE — SAVED LOCALLY`) in header.
- Background sync worker replays queued mutations with UUID idempotency keys upon reconnection.

### 9. Exact IFM Report Exports (PDF, Excel & CSV)
- `GET /api/admin/batches/{id}/export?format=pdf`: Landscape A4 ReportLab export matching exact physical IFM checksheet format with embedded QR/Barcode, stage matrix, tolerance highlights, photo evidence appendix, and sign-off blocks.
- `GET /api/admin/batches/{id}/export?format=xlsx`: OpenPyXL workbook with formatted checksheet grid and decisions tab.
- `GET /api/admin/batches/{id}/export?format=csv`: Single-batch CSV export.
- `GET /api/admin/export-csv`: Full inspection ledger (batch, sheet, product, line, qty, status, round, inspection and review decisions, hold details, field values).
- Export endpoints require the admin's JWT. The frontend downloads them through an authenticated `fetch` and saves the file from a Blob, so plain links don't fail with `401`.

---

## 6. Database Migrations (Alembic)

The database structure is owned by **Alembic migrations**, not by the application. Every schema change is a small, reviewed, versioned file in `backend/migrations/versions/`.

### How it works

| Piece | What it does |
|---|---|
| `alembic.ini`, `backend/migrations/` | Alembic configuration, `env.py`, and the migration files. `0001_baseline.py` is the complete schema as it exists today. |
| `backend/app/db_base.py` | The SQLAlchemy `Base`, on its own. Alembic loads the models through it, so it never imports `main.py`, opens the app's engine, creates tables or inserts data. |
| `backend/app/migrations_check.py` | Read-only checks: which version the database is at, and whether its schema matches the models. |
| `backend/scripts/migrate.py` | What Docker runs: `alembic upgrade head`, but it refuses to touch a database that has tables and no version. |
| `backend/scripts/check_schema_drift.py` | The read-only check that must pass before an existing database is stamped. |
| `backend/scripts/create_super_admin.py` | Creates the one Super Admin account (or `--promote`s an existing one). Refuses if a Super Admin already exists. |

- **The app never creates or changes tables.** At startup it only verifies the database is at the current migration, and **refuses to start** (with the exact next step) if it is not. It never inserts any data.
- **Which database an Alembic command acts on:** `ALEMBIC_DATABASE_URL` if you set it, otherwise the same settings the app uses (`backend/.env`). The target host and database name are **printed on every command**. Read that line before continuing.
- Run every `alembic` command from the project root (the folder containing `alembic.ini`).
- Migration `0001` cannot be downgraded: the generated downgrade would drop every table, so it is blocked on purpose. Restoring the backup is the way back from the baseline.

> **Later migrations:** `0002`-`0004` run automatically at container start. `0004` adds the audit columns and indexes (audit user link becomes `ON DELETE SET NULL`), notification `kind`/`severity`, and the `notification_reads` table, and back-fills existing rows. The examples below show `0001` as the baseline; `0006` adds `sheet_templates.spot_check_count` (supervisor samples per lot, set per sheet by the admin; existing sheets keep 3, new sheets default to 5), `0007` adds `supervisor_lot_reviews.disposition_remarks`, and `0008` replaces it with `check_remarks` (the supervisor's remark per changed check). `0009` adds the `lot_quota_uses` ledger, `0010` the template rules (lot size, samples per lot, frequency), and `0011` a unique index that allows only one Super Admin. The current head is `0011`.

### Fresh database (new, empty)

```powershell
.\.venv\Scripts\Activate.ps1
# backend\.env (or $env:ALEMBIC_DATABASE_URL) must point at the NEW, EMPTY database
alembic upgrade head      # creates every table; prints "Running upgrade  -> 0001, baseline"
alembic current           # expect: 0001 (head)
python run.py             # starts (inserts no data; create the Super Admin with backend/scripts/create_super_admin.py)
```

Docker does this for you: the container runs `backend/scripts/migrate.py` before the app, and if that fails the container exits and the app never starts.

### Adopting an existing database (has tables and data, never migrated)

An existing database already contains the baseline schema, so it is **stamped** (marked as being at `0001`) rather than upgraded. Stamping writes one row to a new `alembic_version` table and changes no table and no data. The app will not start on an unmarked database, and neither `alembic upgrade` through Docker nor the app will ever stamp one for you.

**Never stamp the live database first. Never skip the drift check.** Replace the `<...>` values. If the password contains special characters, URL-encode them (for example `@` becomes `%40`).

**1. Back up the live database** (read-only, safe to run while the app is running):

```powershell
pg_dump -h <LIVE_HOST> -p <LIVE_PORT> -U <USER> -d <LIVE_DBNAME> -Fc -f taa_backup_2026-11-24.dump
```

Keep this file. It is the rollback for everything below. Check it exists and is not empty. If the PostgreSQL client tools are not installed, run the same command inside the database's container, for example `docker exec <db-container> pg_dump -U <USER> -d <LIVE_DBNAME> -Fc -f /tmp/taa_backup.dump`, then `docker cp <db-container>:/tmp/taa_backup.dump .`

**2. Restore it into a separate verification database** (a different database name, ideally on a different or throwaway server, never over the live one):

```powershell
createdb -h <VERIFY_HOST> -p <VERIFY_PORT> -U <USER> taa_verify
pg_restore -h <VERIFY_HOST> -p <VERIFY_PORT> -U <USER> -d taa_verify --no-owner taa_backup_2026-11-24.dump
```

**3. Run the schema drift check against the copy** (read-only; the connection itself is opened read-only):

```powershell
python backend/scripts/check_schema_drift.py "postgresql+psycopg2://<USER>:<PASSWORD>@<VERIFY_HOST>:<VERIFY_PORT>/taa_verify"
echo $LASTEXITCODE
```

**4. Expected result before stamping:**

```
Differences found: 0
RESULT: SAFE TO STAMP. The schema matches the baseline exactly.
```

and exit code `0`. Anything else means **do not stamp**:

| Output | Meaning | What to do |
|---|---|---|
| `MISSING` (table, column, index) | The models expect something the database lacks. The most likely case: an older database missing `supervisor_lot_reviews.spot_checks` / `.comment`. | Do not stamp. Tell the team. For that known case, start the *previous* application version once against the copy (its old startup added those two columns), then run the check again. |
| `DIFFERENT` (type, nullability) | A column exists but is not the same. | Do not stamp. Investigate. |
| `EXTRA` / `EXTRA!` | The database has something the app does not know about. Nothing is ever dropped automatically. | Review it. If it is harmless, re-run with `--allow-extra` to accept it (`EXTRA!`, a required column with no default, always blocks, because the app could not insert rows). |

**5. Rehearse on the verification copy first:**

```powershell
$env:ALEMBIC_DATABASE_URL = "postgresql+psycopg2://<USER>:<PASSWORD>@<VERIFY_HOST>:<VERIFY_PORT>/taa_verify"
alembic stamp 0001        # the target line printed above it must say taa_verify
alembic current           # expect: 0001 (head)
```

Optionally point the app at the copy (`DATABASE_URL`) and confirm it starts and your data is there.

**6. Stamp the live database** (only after steps 1 to 5 passed, and with explicit approval):

```powershell
$env:ALEMBIC_DATABASE_URL = "postgresql+psycopg2://<USER>:<PASSWORD>@<LIVE_HOST>:<LIVE_PORT>/<LIVE_DBNAME>"
alembic stamp 0001        # the target line printed above it must say the LIVE database
alembic current           # expect: 0001 (head)
Remove-Item Env:ALEMBIC_DATABASE_URL
```

Then deploy the new application version. It verifies the version (and that every table exists) at startup and starts normally.

> **If you stamped the wrong database by mistake**, `alembic stamp base` removes the version marker again. It changes only the `alembic_version` table, never your data.

### Everyday commands

| Task | Command |
|---|---|
| Which version is the database at? | `alembic current` |
| What versions exist? | `alembic history` |
| Apply all new migrations | `alembic upgrade head` |
| Undo the most recent migration | `alembic downgrade -1` |
| Preview the SQL without running it | `alembic upgrade head --sql` |
| Check a database against the models (read-only) | `python backend/scripts/check_schema_drift.py "<url>"` |

### Rolling back

1. **Always back up first** (step 1 above) before any migration on a database that holds data.
2. **A later migration** (`0002` and up) can be undone with `alembic downgrade -1`. Check `alembic current` afterwards. A migration that changes data is only as reversible as it was written to be, so the backup is the real safety net.
3. **Past the baseline** is not possible with Alembic (blocked on purpose). Restore the backup into a new database:

```powershell
createdb -h <HOST> -p <PORT> -U <USER> taa_restored
pg_restore -h <HOST> -p <PORT> -U <USER> -d taa_restored --no-owner taa_backup_2026-11-24.dump
```

Then point the app at `taa_restored`. Never restore over a database you are still using.

### Deploying a new version that has new migrations

1. Back up. 2. Deploy the code (the app refuses to start until the database is migrated, which protects you from running new code on an old schema). 3. `alembic upgrade head` (Docker does this on start). 4. `alembic current` should show the new head.

### Changing the database structure (for developers)

1. Edit the models in `backend/app/models.py`.
2. Against a **disposable** database that is at the current head, generate a draft: `alembic revision --autogenerate -m "short description"`.
3. **Read and edit the generated file.** Autogenerate is a draft: check it does exactly what you intend, and write the `downgrade`.
4. Test `alembic upgrade head`, then `alembic downgrade -1`, then `alembic upgrade head` again on a restored copy that holds data, and confirm the data is unchanged.
5. Commit the migration with the model change. Never edit a migration that has already been applied anywhere. Add a new one.

Prefer additive changes (a new nullable column, a new table). Dropping or retyping something that holds data needs its own plan and a backup.

## 7. Troubleshooting

| Problem | Fix |
|---|---|
| Vite: `Failed to resolve import "jsqr"` (or `@zxing/...`) | Dependencies changed – run `npm install` in `frontend`, then restart `npm run dev`. If it persists, delete `frontend\node_modules\.vite` and restart. |
| `http://localhost:8000` shows an old UI or a blank page | Rebuild the frontend: `cd frontend; npm run build` |
| `ModuleNotFoundError` when starting the backend | Activate the venv and run `pip install -r backend\requirements.txt` |
| `pip install` fails on a very new Python (3.13+) | Use Python 3.11 or 3.12: `py -3.12 -m venv .venv` |
| Cannot connect to PostgreSQL | Check the `DB_*` values in `backend\.env` and verify PostgreSQL service is running on port 5432 |
| Port 8000 already in use | `$env:PORT=8001; python run.py` (and update the proxy target in `vite.config.ts` for dev mode) |
| Docker: `set DB_PASSWORD in .env` | Create `.env` from `.env.docker.example` next to `docker-compose.yml` |
| App or container stops with `DATABASE NOT INITIALISED` | The database is empty. Run `alembic upgrade head` (Section 6). |
| App or container stops with `NOT UNDER MIGRATION CONTROL` | The database has tables but was never adopted. Follow *Adopting an existing database* in Section 6. Do not stamp it blindly. |
| `SCHEMA INCOMPLETE` | The database is marked as migrated but some tables are missing. It was probably stamped without the drift check. Nothing was changed. Restore the backup. If the database is empty/new, clear the mistaken stamp with `alembic stamp base` (changes only the version table), then run `alembic upgrade head`. |
| `DATABASE NEEDS MIGRATION` | The code is newer than the database. Back up, then `alembic upgrade head`. |
| `DATABASE IS NEWER THAN THIS CODE` | The database was migrated by a newer release. Deploy the matching application version. |
| `alembic` runs against the wrong database | Read the `[alembic] target database:` line it prints. Set `$env:ALEMBIC_DATABASE_URL` to choose the database explicitly. |

---

##### Sheetal, Yuvraj, ShivaDatta
