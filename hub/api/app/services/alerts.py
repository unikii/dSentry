import asyncio
from concurrent.futures import ThreadPoolExecutor
import ipaddress
import logging
import re
import socket
from urllib.parse import parse_qsl, urlencode, urlparse, urlsplit, urlunparse

import apprise
from aiosqlite import Connection

from app.config import settings
from app.constants import (
    MAX_ALERTS_PER_USER,
    MAX_ENABLED_ALERTS,
    UNHANDLED_EVENT_TYPES,
)
from app.database import write_tx
from app.utils import parse_utc_datetime, stringify_timestamps

logger = logging.getLogger("dsentry.alert")

# Dedicated bounded executor for outbound Apprise HTTP calls so slow/hanging
# alert targets can never starve FastAPI's default threadpool. Lazily recreated
# after lifespan shutdown so ASGI reloads and test suites work cleanly.
_ALERT_EXECUTOR: ThreadPoolExecutor | None = None
_ALERT_NOTIFY_TIMEOUT_SECONDS = 15.0

# Caps on Apprise per-URL request timeout / connect timeout parameters.
_DEFAULT_RTO_SECONDS = 10
_DEFAULT_CTO_SECONDS = 5

_PRIVATE_TARGET_ERROR = (
    "Private alert destinations are disabled; set ALERT_ALLOW_PRIVATE_TARGETS=true "
    "only for a trusted self-hosted target"
)

EVENT_LABELS = {
    "device_smart_fail": "SMART Failure",
    "device_smart_success": "SMART Recovery",
    "device_threshold_warning": "Threshold Warning",
    "device_threshold_critical": "Threshold Critical",
    "device_missing": "Device Missing",
    "device_online": "Device Online",
}

VALID_ALERT_TYPES = {
    "email",
    "discord", "telegram", "slack", "google_chat", "matrix", "mattermost",
    "wechat_work", "dingtalk", "feishu",
    "pushover", "pushbullet", "ntfy", "gotify", "prowl",
    "generic_webhook", "ifttt", "msteams", "linenotify",
}

# Only accept the URL schemes belonging to the selected Apprise service.
# Apprise 2.x uses `wechat` for WeChat Work and `workflow` for MS Teams, and
# no longer provides the `wechatmp` or `faast` plugins.
# Generic webhooks use Apprise's JSON plugin; private-address validation and
# disabled redirects keep that user-controlled destination from becoming an
# SSRF primitive.
ALERT_SCHEMES = {
    "email": set(),
    "generic_webhook": {"json", "jsons"},
    "discord": {"discord"},
    "telegram": {"tgram"},
    "slack": {"slack"},
    "ntfy": {"ntfy", "ntfys"},
    "gotify": {"gotify", "gotifys"},
    "pushover": {"pover"},
    "pushbullet": {"pbul"},
    "google_chat": {"gchat"},
    "matrix": {"matrix", "matrixs"},
    "mattermost": {"mmost", "mmosts"},
    "msteams": {"workflow", "workflows"},
    "wechat_work": {"wechat"},
    "dingtalk": {"dingtalk"},
    "feishu": {"feishu"},
    "prowl": {"prowl"},
    "ifttt": {"ifttt"},
    "linenotify": {"line"},
}

# These services put a user-controlled host in their Apprise URL. Private
# addresses are useful for self-hosted notifications, but must be an explicit
# operator choice rather than an accidental SSRF path on a public instance.
PRIVATE_TARGET_TYPES = {
    "generic_webhook", "msteams", "ntfy", "gotify", "matrix", "mattermost",
}
PRIVATE_HOSTNAMES = {"localhost", "localhost.localdomain", "ip6-localhost"}


# Deliberately pragmatic rather than RFC-complete: reject characters that can
# alter the Apprise query string, while still allowing plus-addressing.
_EMAIL_RE = re.compile(
    r"^[A-Za-z0-9._%+\-]+@"
    r"[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?)+$"
)
_SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.-]*$")

# Apprise follows HTTP redirects by default and re-sends credentials to the
# new origin, and some plugins write persistent cache files or load external
# templates. Alert destinations are user-controlled, so lock down the asset.
_APPRISE_ASSET = apprise.AppriseAsset(
    http_redirects=False,
    storage_mode=apprise.PersistentStoreMode.MEMORY,
    allow_templates=False,
)

# Query parameters that allow arbitrary file/HTTP loading or disk state in
# Apprise plugins (e.g., discord/slack/tgram/workflow `template=file://...` or
# `template=http://...`, ntfy `attach=...`, persistent `store=yes`, `e2ee=yes`).
_FORBIDDEN_ALERT_PARAMS = {"template", "attach", "store", "e2ee"}


def _get_alert_executor() -> ThreadPoolExecutor:
    global _ALERT_EXECUTOR
    if _ALERT_EXECUTOR is None:
        _ALERT_EXECUTOR = ThreadPoolExecutor(max_workers=4, thread_name_prefix="dsentry-alert")
    return _ALERT_EXECUTOR


def shutdown_alert_executor() -> None:
    global _ALERT_EXECUTOR
    if _ALERT_EXECUTOR is not None:
        _ALERT_EXECUTOR.shutdown(wait=False, cancel_futures=True)
        _ALERT_EXECUTOR = None


def _apprise_client() -> apprise.Apprise:
    return apprise.Apprise(asset=_APPRISE_ASSET)


async def _notify_with_timeout(apobj: apprise.Apprise, *, title: str, body: str) -> bool:
    loop = asyncio.get_running_loop()
    return await asyncio.wait_for(
        loop.run_in_executor(
            _get_alert_executor(),
            lambda: apobj.notify(title=title, body=body),
        ),
        timeout=_ALERT_NOTIFY_TIMEOUT_SECONDS,
    )


def _validate_alert_target(alert_type: str, alert_target: str) -> str:
    """Strip and validate an alert target before it reaches Apprise."""
    if alert_type not in VALID_ALERT_TYPES:
        raise ValueError(f"Invalid alert type: {alert_type}")

    target = (alert_target or "").strip()
    if not target:
        raise ValueError("Alert target must not be empty")

    if "://" in target:
        try:
            parsed = urlsplit(target)
            scheme = parsed.scheme.lower()
            host = parsed.hostname
        except ValueError as exc:
            raise ValueError("Invalid alert target URL") from exc

        if not _SCHEME_RE.match(scheme) or scheme not in ALERT_SCHEMES[alert_type]:
            allowed = ", ".join(sorted(ALERT_SCHEMES[alert_type]))
            raise ValueError(
                f"Unsupported URL scheme for {alert_type}; use {allowed or 'a plain value'}"
            )
        _, _, query_str = target.partition("?")
        for k, v in parse_qsl(query_str, keep_blank_values=True):
            kl = k.lower()
            if kl in _FORBIDDEN_ALERT_PARAMS:
                raise ValueError(f"Unsupported query parameter for alert target: {k}")
            if not settings.alert_allow_private_targets:
                if kl == "verify" and v.strip().lower() not in ("yes", "true", "1", "y", "on"):
                    raise ValueError("TLS verification cannot be disabled for public alert targets")
                if alert_type == "generic_webhook" and kl == "method" and v.strip().lower() not in ("post", "put"):
                    raise ValueError("Generic webhook method must be POST or PUT")
        if alert_type in PRIVATE_TARGET_TYPES:
            # Matrix URLs carry the account credentials in the URL itself, so
            # allow them for that service only.
            _validate_network_target(
                parsed,
                host,
                alert_type=alert_type,
                allow_credentials=(alert_type == "matrix"),
            )
        return target

    if alert_type == "email":
        if len(target) > 254 or not _EMAIL_RE.match(target):
            raise ValueError("Invalid email address — use user@example.com")
        return target

    raise ValueError(f"{alert_type} target must be a complete Apprise URL")


def _is_cloud_ntfy_topic(alert_type: str, parsed, normalized_host: str) -> bool:
    """Return True for cloud shorthand like `ntfy://my-topic` (no host/port/path)."""
    if alert_type != "ntfy":
        return False
    try:
        port = parsed.port
    except ValueError:
        return False
    if port is not None or parsed.path not in ("", "/"):
        return False
    if "." in normalized_host or ":" in normalized_host:
        return False
    try:
        ipaddress.ip_address(normalized_host)
        return False
    except ValueError:
        return True


def _validate_network_target(
    parsed,
    host: str | None,
    *,
    alert_type: str = "",
    allow_credentials: bool = False,
) -> None:
    if not host:
        raise ValueError("Alert target must include a hostname")
    if not allow_credentials and (parsed.username or parsed.password):
        raise ValueError("Alert target must not include embedded credentials")
    if settings.alert_allow_private_targets:
        return

    normalized_host = host.rstrip(".").lower()
    if normalized_host in PRIVATE_HOSTNAMES or normalized_host.endswith((".localhost", ".local")):
        raise ValueError(_PRIVATE_TARGET_ERROR)

    # Cloud ntfy shorthand (`ntfy://topic`) puts the topic name in the host
    # slot and always posts to https://ntfy.sh/<topic> rather than resolving
    # the topic as a hostname.
    if _is_cloud_ntfy_topic(alert_type, parsed, normalized_host):
        return

    try:
        addresses = socket.getaddrinfo(normalized_host, None)
    except (OSError, UnicodeError) as exc:
        # Fail closed: an unresolvable host on validation can still resolve to
        # an internal IP during delivery (DNS rebinding / split-horizon).
        raise ValueError("Alert target hostname could not be resolved") from exc
    if not addresses:
        raise ValueError("Alert target hostname could not be resolved")

    for info in addresses:
        address_text = info[4][0]
        try:
            address = ipaddress.ip_address(address_text)
        except ValueError:
            continue
        # Python's IPv4Address.is_global is True for multicast (224.0.0.0/4);
        # reject multicast explicitly alongside non-global addresses.
        if not address.is_global or address.is_multicast:
            raise ValueError(_PRIVATE_TARGET_ERROR)


async def _validate_alert_target_async(alert_type: str, alert_target: str) -> str:
    """Validation performs DNS lookups; keep them off the event loop."""
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_validate_alert_target, alert_type, alert_target),
            timeout=5.0,
        )
    except asyncio.TimeoutError as exc:
        raise ValueError("Alert target DNS lookup timed out") from exc


async def create_alert(
    db: Connection,
    user_id: int,
    alert_name: str | None,
    alert_type: str,
    alert_target: str,
) -> dict:
    alert_target = await _validate_alert_target_async(alert_type, alert_target)

    async with write_tx(db):
        cursor = await db.execute(
            "SELECT COUNT(*) FROM user_alert WHERE user_id = ?",
            (user_id,),
        )
        count = (await cursor.fetchone())[0]
        if count >= MAX_ALERTS_PER_USER:
            raise ValueError(f"Maximum {MAX_ALERTS_PER_USER} alert methods per user")

        cursor = await db.execute(
            "INSERT INTO user_alert (user_id, alert_name, alert_type, alert_target) "
            "VALUES (?, ?, ?, ?) RETURNING *",
            (user_id, alert_name, alert_type, alert_target),
        )
        row = await cursor.fetchone()
    return stringify_timestamps(dict(row), "add_at", "edit_at")


async def list_alerts(db: Connection, user_id: int) -> list[dict]:
    cursor = await db.execute(
        "SELECT * FROM user_alert WHERE user_id = ? ORDER BY add_at DESC, id DESC",
        (user_id,),
    )
    rows = await cursor.fetchall()
    return [stringify_timestamps(dict(r), "add_at", "edit_at") for r in rows]


async def update_alert(
    db: Connection,
    alert_id: int,
    user_id: int,
    enabled: bool | None = None,
    alert_name: str | None = None,
    alert_target: str | None = None,
) -> dict | None:
    cursor = await db.execute(
        "SELECT * FROM user_alert WHERE id = ? AND user_id = ?",
        (alert_id, user_id),
    )
    existing_row = await cursor.fetchone()
    if existing_row is None:
        return None

    existing = dict(existing_row)

    if enabled is True and existing["alert_type"] == "email":
        if not settings.smtp_url:
            raise ValueError("SMTP_URL is not configured — email alerts unavailable")

    fields = []
    args: list[object] = []

    if alert_name is not None:
        fields.append("alert_name = ?")
        args.append(alert_name)
    if alert_target is not None:
        alert_target = await _validate_alert_target_async(existing["alert_type"], alert_target)
        fields.append("alert_target = ?")
        args.append(alert_target)
    if enabled is not None:
        fields.append("enabled = ?")
        args.append(1 if enabled else 0)

    if not fields:
        return stringify_timestamps(existing, "add_at", "edit_at")

    fields.append("edit_at = datetime('now')")
    args.extend([alert_id, user_id])

    where = "id = ? AND user_id = ?"
    if enabled is True:
        # Check-and-enable in one statement: two concurrent enables cannot
        # both pass a separate COUNT check and produce a third enabled alert.
        where += (
            " AND (SELECT COUNT(*) FROM user_alert "
            "WHERE user_id = ? AND enabled = 1 AND id != ?) < ?"
        )
        args.extend([user_id, alert_id, MAX_ENABLED_ALERTS])

    cursor = await db.execute(
        f"UPDATE user_alert SET {', '.join(fields)} WHERE {where} RETURNING *",
        args,
    )
    row = await cursor.fetchone()
    await db.commit()
    if row is None:
        if enabled is True:
            check = await db.execute(
                "SELECT 1 FROM user_alert WHERE id = ? AND user_id = ?",
                (alert_id, user_id),
            )
            if await check.fetchone() is not None:
                raise ValueError(f"Maximum {MAX_ENABLED_ALERTS} enabled alert methods per user")
        return None
    return stringify_timestamps(dict(row), "add_at", "edit_at")


async def delete_alert(db: Connection, alert_id: int, user_id: int) -> bool:
    cursor = await db.execute(
        "DELETE FROM user_alert WHERE id = ? AND user_id = ? RETURNING id",
        (alert_id, user_id),
    )
    row = await cursor.fetchone()
    await db.commit()
    return row is not None


async def get_enabled_alerts_for_user(db: Connection, user_id: int) -> list[dict]:
    cursor = await db.execute(
        "SELECT * FROM user_alert WHERE user_id = ? AND enabled = 1",
        (user_id,),
    )
    rows = await cursor.fetchall()
    return [stringify_timestamps(dict(r), "add_at", "edit_at") for r in rows]


async def insert_event(
    db: Connection,
    user_id: int,
    event_type: str,
    device_id: int | None = None,
    note: str | None = None,
    collected_at: str | None = None,
) -> dict:
    collected = parse_utc_datetime(collected_at)
    if collected is not None:
        ts_str = collected.isoformat()
        cursor = await db.execute(
            "INSERT INTO events (user_id, event_type, device_id, note, add_at) "
            "VALUES (?, ?, ?, ?, ?) RETURNING *",
            (user_id, event_type, device_id, note, ts_str),
        )
    else:
        ts_str = None
        cursor = await db.execute(
            "INSERT INTO events (user_id, event_type, device_id, note) "
            "VALUES (?, ?, ?, ?) RETURNING *",
            (user_id, event_type, device_id, note),
        )
    row = await cursor.fetchone()
    result = dict(row)

    if device_id and event_type in UNHANDLED_EVENT_TYPES:
        # Advance last_event_at monotonically so replayed older outbox events
        # never overwrite a newer timestamp.
        if ts_str is not None:
            await db.execute(
                "UPDATE device SET last_event_at = ? "
                "WHERE id = ? AND user_id = ? "
                "AND (last_event_at IS NULL OR datetime(last_event_at) < datetime(?))",
                (ts_str, device_id, user_id, ts_str),
            )
        else:
            await db.execute(
                "UPDATE device SET last_event_at = datetime('now') "
                "WHERE id = ? AND user_id = ? "
                "AND (last_event_at IS NULL OR datetime(last_event_at) < datetime('now'))",
                (device_id, user_id),
            )

    return result


async def send_event_alerts(
    db: Connection,
    user_id: int,
    event_type: str,
    device_id: int | None = None,
    note: str | None = None,
    event_id: int | None = None,
    *,
    commit: bool = True,
) -> bool:
    """Deliver one event's alerts. Returns False only for a retryable failure."""
    cursor = await db.execute("SELECT status FROM users WHERE id = ?", (user_id,))
    user_row = await cursor.fetchone()
    if user_row is None or user_row["status"] != 0:
        return True

    alerts = await get_enabled_alerts_for_user(db, user_id)
    if not alerts:
        return True

    device_name = None
    if device_id:
        cursor = await db.execute(
            "SELECT model_name, serial_number FROM device WHERE id = ? AND user_id = ? AND archived = 0",
            (device_id, user_id),
        )
        dev = await cursor.fetchone()
        if dev:
            device_name = f"{dev['model_name']} ({dev['serial_number']})"

    label = EVENT_LABELS.get(event_type, event_type)
    title = f"dSentry: {label}"

    body_parts = []
    if device_name:
        body_parts.append(f"Device: {device_name}")
    if note:
        body_parts.append(f"Summary: {note}")
    body = "\n".join(body_parts) if body_parts else label

    deliverable: list[tuple[int, str, apprise.Apprise]] = []
    for n in alerts:
        url = await _build_apprise_url_async(n["alert_type"], n["alert_target"])
        if not url:
            logger.warning(
                "Skipping %s alert id=%s: target is invalid or the required server configuration is missing",
                n["alert_type"],
                n["id"],
            )
            continue
        apobj = _apprise_client()
        try:
            # add() returns False for URLs Apprise cannot handle; None
            # (returned by some test doubles) means "accepted".
            if apobj.add(url) is False:
                logger.warning("Skipping alert id=%s: Apprise rejected target URL", n["id"])
                continue
        except Exception as e:
            logger.warning("Skipping alert id=%s: %s", n["id"], type(e).__name__)
            continue
        if len(apobj) > 0:
            deliverable.append((n["id"], n["alert_type"], apobj))

    if not deliverable:
        # No configured target is deliverable. Retrying cannot fix that, so
        # treat it as a permanent (non-retryable) outcome.
        logger.warning("No deliverable alerts for event %s (user %s)", event_type, user_id)
        return True

    # Notify each target independently so a partial failure (one target down,
    # another up) does not endlessly re-spam the working target on retries.
    succeeded = 0
    for alert_id, alert_type, apobj in deliverable:
        try:
            ok = await _notify_with_timeout(apobj, title=title, body=body)
            if ok:
                succeeded += 1
            else:
                logger.error(
                    "Alert delivery failed for %s alert id=%s (event %s, user %s)",
                    alert_type, alert_id, event_type, user_id,
                )
        except asyncio.TimeoutError:
            logger.error(
                "Alert delivery timed out for %s alert id=%s (event %s, user %s)",
                alert_type, alert_id, event_type, user_id,
            )
        except Exception as e:
            logger.error("Failed to send %s alert id=%s: %s", alert_type, alert_id, type(e).__name__)

    if succeeded == 0:
        return False

    if event_id:
        await db.execute(
            "UPDATE events SET alert_at = datetime('now') WHERE id = ?",
            (event_id,),
        )
        if commit:
            await db.commit()
    logger.info("Sent %d/%d alert(s) for event %s", succeeded, len(deliverable), event_type)
    return True


async def user_has_enabled_alerts(db: Connection, user_id: int) -> bool:
    cursor = await db.execute(
        "SELECT 1 FROM user_alert WHERE user_id = ? AND enabled = 1 LIMIT 1",
        (user_id,),
    )
    return await cursor.fetchone() is not None


async def enqueue_event_alert(
    db: Connection,
    user_id: int,
    event_id: int,
    event_type: str,
    device_id: int | None,
    note: str | None,
) -> None:
    """Persist alert delivery in the same transaction as its event."""
    await db.execute(
        "INSERT OR IGNORE INTO event_alert_queue "
        "(event_id, user_id, event_type, device_id, note) VALUES (?, ?, ?, ?, ?)",
        (event_id, user_id, event_type, device_id, note),
    )


# Attempts are spaced 1, 5, 15, 60, and 300 seconds apart, then given up on.
ALERT_RETRY_BACKOFF_SECONDS = (1, 5, 15, 60, 300)
ALERT_MAX_ATTEMPTS = len(ALERT_RETRY_BACKOFF_SECONDS) + 1


async def process_pending_event_alerts(
    db: Connection, *, event_id: int | None = None, limit: int = 10
) -> int:
    """Deliver due queued alerts. Returns the number of successful deliveries."""
    sql = (
        "SELECT id FROM event_alert_queue "
        "WHERE attempts < ? AND next_at <= datetime('now')"
    )
    args: list[object] = [ALERT_MAX_ATTEMPTS]
    if event_id is not None:
        sql += " AND event_id = ?"
        args.append(event_id)
    sql += " ORDER BY id LIMIT ?"
    args.append(limit)

    cursor = await db.execute(sql, args)
    candidates = [int(row["id"]) for row in await cursor.fetchall()]
    delivered_count = 0

    for queue_id in candidates:
        # Claim atomically so the immediate background task and the periodic
        # retry worker cannot both send the same alert.
        claim = await db.execute(
            "UPDATE event_alert_queue "
            "SET next_at = datetime('now', '+10 minutes') "
            "WHERE id = ? AND attempts < ? AND next_at <= datetime('now') "
            "RETURNING *",
            (queue_id, ALERT_MAX_ATTEMPTS),
        )
        row = await claim.fetchone()
        await db.commit()
        if row is None:
            continue

        item = dict(row)
        try:
            ok = await send_event_alerts(
                db,
                item["user_id"],
                item["event_type"],
                device_id=item["device_id"],
                note=item["note"],
                event_id=item["event_id"],
                commit=False,
            )
        except Exception as exc:
            logger.error("Alert delivery raised %s for event %s", type(exc).__name__, item["event_id"])
            ok = False
            item["last_error"] = type(exc).__name__

        if ok:
            await db.execute(
                "DELETE FROM event_alert_queue WHERE id = ?", (queue_id,)
            )
            await db.commit()
            delivered_count += 1
            continue

        attempts = int(item["attempts"]) + 1
        if attempts >= ALERT_MAX_ATTEMPTS:
            logger.error(
                "Giving up on alert for event %s after %d attempts",
                item["event_id"],
                attempts,
            )
            await db.execute(
                "DELETE FROM event_alert_queue WHERE id = ?", (queue_id,)
            )
        else:
            delay = ALERT_RETRY_BACKOFF_SECONDS[attempts - 1]
            await db.execute(
                "UPDATE event_alert_queue "
                "SET attempts = ?, next_at = datetime('now', ?), last_error = ? "
                "WHERE id = ?",
                (
                    attempts,
                    f"+{delay} seconds",
                    item.get("last_error") or "delivery failed",
                    queue_id,
                ),
            )
        await db.commit()

    return delivered_count


async def send_test_alert(
    db: Connection,
    alert_id: int,
    user_id: int,
) -> bool:
    cursor = await db.execute(
        "SELECT * FROM user_alert WHERE id = ? AND user_id = ?",
        (alert_id, user_id),
    )
    row = await cursor.fetchone()
    if row is None:
        return False

    n = stringify_timestamps(dict(row), "add_at", "edit_at")
    url = await _build_apprise_url_async(n["alert_type"], n["alert_target"])
    if not url:
        return False

    apobj = _apprise_client()
    try:
        if apobj.add(url) is False:
            logger.error("Test alert %s: Apprise rejected target URL", alert_id)
            return False
    except Exception as e:
        logger.error("Test alert %s failed to parse target: %s", alert_id, type(e).__name__)
        return False

    try:
        delivered = await _notify_with_timeout(
            apobj,
            title="dSentry: Test Alert",
            body="This is a test alert from dSentry. If you see this, your alert method is configured correctly.",
        )
        if not delivered:
            logger.error("Test alert %s: delivery failed", alert_id)
            return False
        return True
    except asyncio.TimeoutError:
        logger.error("Test alert %s: timed out", alert_id)
        return False
    except Exception as e:
        logger.error("Test alert %s failed: %s", alert_id, type(e).__name__)
        return False


async def _build_apprise_url_async(alert_type: str, alert_target: str) -> str:
    """Build a URL without blocking the event loop on DNS validation."""
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(_build_apprise_url, alert_type, alert_target),
            timeout=5.0,
        )
    except asyncio.TimeoutError:
        logger.warning("Skipping %s alert target: DNS lookup timed out", alert_type)
        return ""


def _clamp_timeout(raw: str, default_max: int) -> str:
    try:
        val = float(raw)
        if 0 < val <= default_max:
            return raw
    except (TypeError, ValueError):
        pass
    return str(default_max)


_BLOCKED_APPRISE_PARAMS = {
    "redirect", "rto", "cto", "retry", "wait", "discovery",
    "template", "attach", "store", "e2ee",
}
_SAFE_WEBHOOK_METHODS = {"post", "put"}


def _build_apprise_url(alert_type: str, alert_target: str) -> str:
    try:
        target = _validate_alert_target(alert_type, alert_target)
    except ValueError as exc:
        logger.warning("Skipping invalid %s alert target: %s", alert_type, exc)
        return ""

    if alert_type == "email":
        smtp_url = settings.smtp_url
        if not smtp_url:
            return ""

        parsed = urlparse(smtp_url)
        # Preserve operator-supplied parameters while encoding the recipient
        # safely and enforcing timeout/retry bounds.
        rto = str(_DEFAULT_RTO_SECONDS)
        cto = str(_DEFAULT_CTO_SECONDS)
        pairs: list[tuple[str, str]] = []
        for k, v in parse_qsl(parsed.query, keep_blank_values=True):
            kl = k.lower()
            if kl == "to":
                continue
            if kl == "rto":
                rto = _clamp_timeout(v, _DEFAULT_RTO_SECONDS)
                continue
            if kl == "cto":
                cto = _clamp_timeout(v, _DEFAULT_CTO_SECONDS)
                continue
            if kl in {"retry", "wait", "store"}:
                continue
            pairs.append((k, v))
        pairs.extend([
            ("to", target),
            ("rto", rto),
            ("cto", cto),
            ("retry", "0"),
            ("store", "no"),
        ])
        return urlunparse(parsed._replace(query=urlencode(pairs)))

    # Non-email targets are guaranteed to contain "://" after _validate_alert_target.
    # Split on '?' directly rather than urlparse() so Apprise URLs whose path
    # contains `#channel` / `#room` (Slack, Matrix) are not mangled into URL
    # fragments before the query string.
    base, _, query_str = target.partition("?")
    rto = str(_DEFAULT_RTO_SECONDS)
    cto = str(_DEFAULT_CTO_SECONDS)
    filtered: list[tuple[str, str]] = []
    for k, v in parse_qsl(query_str, keep_blank_values=True):
        kl = k.lower()
        if kl == "rto":
            rto = _clamp_timeout(v, _DEFAULT_RTO_SECONDS)
            continue
        if kl == "cto":
            cto = _clamp_timeout(v, _DEFAULT_CTO_SECONDS)
            continue
        if kl in _BLOCKED_APPRISE_PARAMS:
            continue
        if not settings.alert_allow_private_targets:
            if kl == "verify":
                continue
            if alert_type == "generic_webhook" and kl == "method" and v.strip().lower() not in _SAFE_WEBHOOK_METHODS:
                continue
        filtered.append((k, v))

    # Enforce security & resource bounds in canonical lowercase (Apprise parses
    # query params case-insensitively, so stripping all case variants above
    # prevents REDIRECT=yes / template=... / rto=999 / retry=50 bypasses).
    filtered.extend([
        ("redirect", "no"),
        ("rto", rto),
        ("cto", cto),
        ("retry", "0"),
        ("store", "no"),
    ])
    if not settings.alert_allow_private_targets:
        filtered.append(("verify", "yes"))
    if alert_type == "matrix" and not settings.alert_allow_private_targets:
        # Disable Matrix .well-known discovery when private targets are blocked
        # so an external homeserver cannot redirect requests to private IPs.
        filtered.append(("discovery", "no"))
    return f"{base}?{urlencode(filtered)}"
