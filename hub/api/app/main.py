import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.config import RETENTION_RE, settings
from app.database import init_sqlite, open_db, write_tx
from app.metrics import close_metrics_client, init_metrics_client, metrics_health
from app.models.common import APIResponse, NamedResp
from app.services.alerts import process_pending_event_alerts, shutdown_alert_executor
from app.services.auth import resolve_jwt_secret
import app.routes.devices as devices
import app.routes.events as events
import app.routes.nodes as nodes
import app.routes.push as push
import app.routes.alerts as alerts
import app.routes.oauth as oauth
import app.routes.sessions as sessions
import app.routes.users as users

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("dsentry")


class EnvsResponse(BaseModel):
    run_mode: str
    metrics_data_lifespan: str
    global_push_interval: int
    global_node_per_user: int
    global_device_per_node: int
    global_raw_push_base: str
    global_raw_push_plain: bool
    smtp_enabled: bool
    oauth_providers: list[str]
    login_notify_banner: str | None = None


class HealthResponse(BaseModel):
    status: str
    sqlite: bool
    victoriametrics: bool


async def _ensure_private_admin(db) -> None:
    """Create the default admin account on a fresh database, nothing more.

    If any user already exists the bootstrap is skipped entirely. The admin
    starts without a password and signs in without one; the owner may set a
    password under Settings, from which point it is required.
    """
    async with write_tx(db):
        cursor = await db.execute("SELECT COUNT(*) AS n FROM users")
        row = await cursor.fetchone()
        if row and row["n"] > 0:
            logger.info("Users already exist — skipping admin bootstrap")
            return

        await db.execute(
            "INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'admin', NULL)",
        )
    logger.info("Default admin user created (no password set)")


async def _alert_retry_worker() -> None:
    """Retry alerts persisted by the event transaction but not yet delivered."""
    while True:
        await asyncio.sleep(10)
        try:
            async with open_db() as db:
                delivered = await process_pending_event_alerts(db)
                if delivered:
                    logger.info("Retried %d queued alert(s) successfully", delivered)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Alert retry worker failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("dSentry starting in %s mode", settings.run_mode)
    await init_sqlite()
    await init_metrics_client()

    # Single-instance setup: auto-generate + persist the JWT secret when unset,
    # in both private and public modes. Set JWT_SECRET explicitly if you prefer
    # managed secrets; deleting data/jwt_secret invalidates all issued tokens.
    resolve_jwt_secret()

    if settings.run_mode == "private":
        async with open_db() as db:
            await _ensure_private_admin(db)

    try:
        if await metrics_health():
            logger.info("VictoriaMetrics connected")
        else:
            logger.warning("VictoriaMetrics unavailable — metrics will not be stored")
    except Exception:
        logger.warning("VictoriaMetrics unavailable — metrics will not be stored")

    retry_task = asyncio.create_task(_alert_retry_worker())
    try:
        yield
    finally:
        retry_task.cancel()
        await asyncio.gather(retry_task, return_exceptions=True)
        await close_metrics_client()
        shutdown_alert_executor()
        logger.info("dSentry shut down")


_docs_kwargs = {}
if not settings.api_docs_enabled:
    _docs_kwargs = {"docs_url": None, "redoc_url": None, "openapi_url": None}

app = FastAPI(
    title="dSentry",
    description="Self-hosted storage health monitoring service",
    version=settings.app_version,
    lifespan=lifespan,
    **_docs_kwargs,
)

_MAX_REQUEST_BODY_BYTES = 20 * 1024 * 1024


class _MaxBodySizeMiddleware:
    """Enforce a hard HTTP request body cap even when API is accessed directly."""

    def __init__(self, app, max_bytes: int = _MAX_REQUEST_BODY_BYTES):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        for key, value in scope.get("headers", ()):
            if key.lower() == b"content-length":
                try:
                    if int(value) > self.max_bytes:
                        resp = JSONResponse(
                            status_code=413,
                            content=APIResponse.fail("Request body too large", status=1).model_dump(),
                        )
                        await resp(scope, receive, send)
                        return
                except ValueError:
                    pass
                break

        received = 0
        too_large = False

        async def limited_receive():
            nonlocal received, too_large
            message = await receive()
            if message["type"] == "http.request":
                body = message.get("body", b"")
                received += len(body)
                if received > self.max_bytes:
                    too_large = True
                    raise _BodyTooLargeError()
            return message

        try:
            await self.app(scope, limited_receive, send)
        except _BodyTooLargeError:
            resp = JSONResponse(
                status_code=413,
                content=APIResponse.fail("Request body too large", status=1).model_dump(),
            )
            await resp(scope, receive, send)


class _BodyTooLargeError(Exception):
    pass


app.add_middleware(_MaxBodySizeMiddleware)

cors_origins = [o.strip() for o in settings.cors_allowed_origins.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(
        status_code=exc.status_code,
        headers=exc.headers,
        content=APIResponse.fail(
            message=str(exc.detail),
            status=1,
        ).model_dump(),
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    # Do not log Pydantic's "input" field: malformed requests can contain
    # credentials or other user data.
    safe_errors = [
        {"loc": e.get("loc"), "type": e.get("type"), "msg": e.get("msg")}
        for e in exc.errors()
    ]
    logger.warning("Validation error: %s", safe_errors)
    return JSONResponse(
        status_code=422,
        content=APIResponse.fail(
            message="Request validation failed",
            status=1,
        ).model_dump(),
    )


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error: %s", exc)
    return JSONResponse(
        status_code=500,
        content=APIResponse.fail(
            message="Internal server error",
            status=1,
        ).model_dump(),
    )


app.include_router(sessions.router)
app.include_router(oauth.router)
app.include_router(users.router)
app.include_router(nodes.router)
app.include_router(push.router)
app.include_router(devices.router)
app.include_router(events.router)
app.include_router(alerts.router)


def _retention_text(value: str) -> str:
    if value == "100y":
        return "Forever"
    match = RETENTION_RE.fullmatch(value)
    if match is None:
        return value
    amount = int(match.group(1))
    unit = match.group(2)
    if unit == "y":
        return f"{amount} year(s)"
    if unit in ("", "M"):
        return f"{amount} month(s)"
    if unit == "w":
        return f"{amount} week(s)"
    if unit == "d":
        return f"{amount} day(s)"
    return f"{amount} hour(s)"


@app.get("/health", response_model=HealthResponse, operation_id="health_check")
async def health_check():
    sqlite_ok = False
    try:
        async with open_db() as db:
            cursor = await db.execute("SELECT 1")
            sqlite_ok = (await cursor.fetchone()) is not None
    except Exception:
        sqlite_ok = False

    vm_ok = await metrics_health()
    payload = HealthResponse(
        status="ok" if sqlite_ok else "error",
        sqlite=sqlite_ok,
        victoriametrics=vm_ok,
    )
    if not sqlite_ok:
        return JSONResponse(status_code=503, content=payload.model_dump())
    return payload


@app.get("/envs", response_model=NamedResp("Envs", EnvsResponse), operation_id="get_envs")
async def get_envs():
    retention_text = _retention_text(settings.victoriametrics_retention)
    return APIResponse.ok(
        EnvsResponse(
            run_mode=settings.run_mode,
            metrics_data_lifespan=retention_text,
            global_push_interval=settings.global_push_interval,
            global_node_per_user=settings.global_node_per_user,
            global_device_per_node=settings.global_device_per_node,
            global_raw_push_base=settings.global_raw_push_base,
            global_raw_push_plain=settings.global_raw_push_plain,
            smtp_enabled=bool(settings.smtp_url),
            oauth_providers=oauth.configured_oauth_providers(),
            login_notify_banner=settings.login_notify_banner or None,
        )
    )
