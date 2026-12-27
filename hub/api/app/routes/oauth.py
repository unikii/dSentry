import base64
import hashlib
import logging
import random
import secrets
import sqlite3
import string
import time
from hmac import compare_digest
from urllib.parse import urlencode, urlsplit

import httpx
import jwt
from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import RedirectResponse

from app.config import settings
from app.database import write_tx
from app.dependencies import get_db
from app.models.common import APIResponse, NamedResp
from app.models.user import LoginResponse
from app.routes.sessions import _client_ip
from app.services.alerts import create_alert
from app.services.node import get_effective_limits
from app.services.ratelimit import LoginRateLimiter
from app.services.session_service import create_session
from app.utils import build_user_response, normalize_username

router = APIRouter(prefix="/oauth", tags=["oauth"])

logger = logging.getLogger("dsentry.oauth")

OAUTH_STATE_COOKIE = "dsentry_oauth_state"
OAUTH_PKCE_COOKIE = "dsentry_oauth_pkce"
OAUTH_STATE_MAX_AGE = 600
_OAUTH_HTTP_TIMEOUT = 15.0

_oauth_ip_limiter = LoginRateLimiter(max_failures=30, window_seconds=15 * 60)

_OAUTH_ENDPOINTS = {
    "github": {
        "authorize_url": "https://github.com/login/oauth/authorize",
        "token_url": "https://github.com/login/oauth/access_token",
        "userinfo_url": "https://api.github.com/user",
        "scope": "read:user",
    },
    "google": {
        "authorize_url": "https://accounts.google.com/o/oauth2/v2/auth",
        "token_url": "https://oauth2.googleapis.com/token",
        "userinfo_url": "https://www.googleapis.com/oauth2/v2/userinfo",
        "scope": "openid email profile",
    },
}


def _get_oauth_config(provider: str) -> dict[str, str] | None:
    base = _OAUTH_ENDPOINTS.get(provider)
    if base is None:
        return None
    if provider == "github":
        client_id = settings.github_client_id
        client_secret = settings.github_client_secret
    else:
        client_id = settings.google_client_id
        client_secret = settings.google_client_secret
    return {**base, "client_id": client_id, "client_secret": client_secret}


def configured_oauth_providers() -> list[str]:
    """Return OAuth provider names that have both client_id and client_secret set."""
    providers: list[str] = []
    for name in _OAUTH_ENDPOINTS:
        cfg = _get_oauth_config(name)
        if cfg and cfg["client_id"] and cfg["client_secret"]:
            providers.append(name)
    return providers


def _parse_origin(uri: str) -> tuple[str, str, int | None] | None:
    parsed = urlsplit(uri)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
        return None
    if parsed.username or parsed.password:
        return None
    try:
        port = parsed.port
    except ValueError:
        return None

    scheme = parsed.scheme.lower()
    if (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        port = None
    return scheme, parsed.hostname.rstrip(".").lower(), port


def _parse_origins_csv(raw: str) -> set[tuple[str, str, int | None]]:
    return {
        parsed
        for origin in raw.split(",")
        if (parsed := _parse_origin(origin.strip())) is not None
    }


ALLOWED_REDIRECT_ORIGINS = _parse_origins_csv(settings.oauth_allowed_origins)


def _validate_redirect_uri(uri: str) -> bool:
    parsed_origin = _parse_origin(uri)
    if parsed_origin is None:
        return False
    split = urlsplit(uri)
    if split.query or split.fragment or ".." in split.path.split("/"):
        return False
    if not (split.path == "/oauth/callback" or split.path.startswith("/oauth/callback/")):
        return False
    return (
        parsed_origin in ALLOWED_REDIRECT_ORIGINS
        or parsed_origin in _parse_origins_csv(settings.oauth_allowed_origins)
    )


def _pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _random_username() -> str:
    return "".join(secrets.choice(string.ascii_lowercase) for _ in range(10))


def _sign_state(provider: str, redirect_uri: str, nonce: str) -> str:
    payload = {
        "provider": provider,
        "redirect_uri": redirect_uri,
        "nonce": nonce,
        "exp": int(time.time()) + OAUTH_STATE_MAX_AGE,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def _verify_state(token: str, provider: str) -> dict | None:
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[settings.jwt_algorithm],
            options={"require": ["exp", "provider", "nonce", "redirect_uri"]},
        )
        if payload.get("provider") != provider:
            return None
        return payload
    except Exception:
        return None


def _state_matches_cookie(state_data: dict, cookie_nonce: str | None) -> bool:
    state_nonce = state_data.get("nonce")
    return (
        isinstance(state_nonce, str)
        and bool(cookie_nonce)
        and compare_digest(state_nonce, cookie_nonce)
    )


@router.get("/providers/{provider}/login", operation_id="oauth_login")
async def oauth_login(request: Request, provider: str, redirect_uri: str = Query(...)):
    ip_key = _client_ip(request)
    if _oauth_ip_limiter.retry_after(ip_key) > 0:
        return APIResponse.fail("Too many OAuth requests, please try again later", status=1, notify=True)

    # In private mode the UI hides OAuth buttons; enforce the same rule on the
    # API so configured provider credentials cannot silently become a public
    # sign-up path.
    if settings.run_mode != "public":
        return APIResponse.fail("OAuth sign-in is disabled in private mode", status=1)

    cfg = _get_oauth_config(provider)
    if not cfg:
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail(f"Unknown provider: {provider}", status=1)
    if not cfg["client_id"] or not cfg["client_secret"]:
        return APIResponse.fail(f"{provider} OAuth is not configured", status=1)
    if not _validate_redirect_uri(redirect_uri):
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail("Invalid redirect_uri", status=1)

    nonce = secrets.token_urlsafe(32)
    code_verifier = secrets.token_urlsafe(48)
    state = _sign_state(provider, redirect_uri, nonce)

    params = {
        "client_id": cfg["client_id"],
        "redirect_uri": redirect_uri,
        "scope": cfg["scope"],
        "response_type": "code",
        "state": state,
        "code_challenge": _pkce_challenge(code_verifier),
        "code_challenge_method": "S256",
    }
    is_https = urlsplit(redirect_uri).scheme.lower() == "https"
    redirect = RedirectResponse(f"{cfg['authorize_url']}?{urlencode(params)}")
    redirect.set_cookie(
        OAUTH_STATE_COOKIE,
        nonce,
        max_age=OAUTH_STATE_MAX_AGE,
        httponly=True,
        secure=is_https,
        samesite="lax",
        path="/",
    )
    redirect.set_cookie(
        OAUTH_PKCE_COOKIE,
        code_verifier,
        max_age=OAUTH_STATE_MAX_AGE,
        httponly=True,
        secure=is_https,
        samesite="lax",
        path="/",
    )
    return redirect


@router.get(
    "/providers/{provider}/callback",
    response_model=NamedResp("OAuthLogin", LoginResponse),
    operation_id="oauth_callback",
)
async def oauth_callback(
    request: Request,
    response: Response,
    provider: str,
    code: str = Query(...),
    state: str = Query(...),
    redirect_uri: str = Query(...),
    db=Depends(get_db),
):
    ip_key = _client_ip(request)
    if _oauth_ip_limiter.retry_after(ip_key) > 0:
        return APIResponse.fail("Too many OAuth requests, please try again later", status=1, notify=True)

    cfg = _get_oauth_config(provider)
    if not cfg:
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail(f"Unknown provider: {provider}", status=1)
    if not cfg["client_id"] or not cfg["client_secret"]:
        return APIResponse.fail(f"{provider} OAuth is not configured", status=1)

    state_data = _verify_state(state, provider)
    if state_data is None:
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail("Invalid state parameter — possible CSRF attack", status=1)

    if not _state_matches_cookie(state_data, request.cookies.get(OAUTH_STATE_COOKIE)):
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail("Invalid OAuth session — please try signing in again", status=1)

    code_verifier = request.cookies.get(OAUTH_PKCE_COOKIE)
    is_https = urlsplit(redirect_uri).scheme.lower() == "https"
    response.delete_cookie(OAUTH_STATE_COOKIE, path="/", httponly=True, secure=is_https, samesite="lax")
    response.delete_cookie(OAUTH_PKCE_COOKIE, path="/", httponly=True, secure=is_https, samesite="lax")

    if settings.run_mode != "public":
        return APIResponse.fail("OAuth sign-in is disabled in private mode", status=1)

    if not _validate_redirect_uri(redirect_uri):
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail("Invalid redirect_uri", status=1)

    if state_data.get("redirect_uri") != redirect_uri:
        _oauth_ip_limiter.record_failure(ip_key)
        return APIResponse.fail("redirect_uri mismatch", status=1)

    try:
        async with httpx.AsyncClient(timeout=_OAUTH_HTTP_TIMEOUT) as client:
            token_payload = {
                "grant_type": "authorization_code",
                "client_id": cfg["client_id"],
                "client_secret": cfg["client_secret"],
                "code": code,
                "redirect_uri": state_data["redirect_uri"],
            }
            if code_verifier:
                token_payload["code_verifier"] = code_verifier
            token_resp = await client.post(
                cfg["token_url"],
                data=token_payload,
                headers={"Accept": "application/json"},
            )
            if token_resp.status_code != 200:
                logger.warning(
                    "OAuth token exchange failed for %s (HTTP %s)",
                    provider,
                    token_resp.status_code,
                )
                return APIResponse.fail("Failed to get access token", status=1)
            token_json = token_resp.json()
            access_token = token_json.get("access_token") if isinstance(token_json, dict) else None
            if not access_token:
                return APIResponse.fail("Failed to get access token", status=1)

            user_resp = await client.get(
                cfg["userinfo_url"],
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if user_resp.status_code != 200:
                logger.warning(
                    "OAuth userinfo request failed for %s (HTTP %s)",
                    provider,
                    user_resp.status_code,
                )
                return APIResponse.fail("Failed to get OAuth user profile", status=1)
            user_data = user_resp.json()
            if not isinstance(user_data, dict):
                return APIResponse.fail("Failed to get OAuth user profile", status=1)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("OAuth provider %s communication failed: %s", provider, exc)
        return APIResponse.fail("OAuth provider communication failed", status=1)

    oauth_id = str(user_data.get("id") or "")
    if not oauth_id:
        return APIResponse.fail("OAuth provider did not return a user id", status=1)
    raw_username = user_data.get("login") or user_data.get("name") or _random_username()
    try:
        username = normalize_username(raw_username)[:100]
    except ValueError:
        username = _random_username()
    email = user_data.get("email")

    created_new = False
    async with write_tx(db):
        cursor = await db.execute(
            "SELECT * FROM users WHERE oauth_provider = ? AND oauth_id = ?",
            (provider, oauth_id),
        )
        existing = await cursor.fetchone()
        if existing:
            user_dict = dict(existing)
        else:
            user_dict = None
            for attempt in range(4):
                name_to_try = username
                if attempt > 0:
                    suffix = "".join(random.choices(string.ascii_lowercase, k=5))
                    base = username[:45] if len(username) > 45 else username
                    name_to_try = base + "_" + suffix
                try:
                    cursor = await db.execute(
                        "INSERT INTO users (oauth_provider, oauth_id, username) "
                        "VALUES (?, ?, ?) RETURNING *",
                        (provider, oauth_id, name_to_try),
                    )
                    user_dict = dict(await cursor.fetchone())
                    created_new = True
                    break
                except sqlite3.IntegrityError:
                    # Check if a concurrent callback inserted the same OAuth identity.
                    check = await db.execute(
                        "SELECT * FROM users WHERE oauth_provider = ? AND oauth_id = ?",
                        (provider, oauth_id),
                    )
                    concurrent = await check.fetchone()
                    if concurrent is not None:
                        user_dict = dict(concurrent)
                        break
                    if attempt == 3:
                        raise

    assert user_dict is not None
    if user_dict.get("status", 0) != 0:
        return APIResponse.fail("Account is disabled", status=1)

    if created_new and email:
        try:
            await create_alert(
                db, user_dict["id"],
                alert_name="OAuth Email",
                alert_type="email",
                alert_target=email,
            )
        except ValueError as exc:
            # The account already exists at this point; an unusable
            # provider email must not turn a successful login into a 500.
            logger.warning("Could not add OAuth email alert: %s", exc)

    node_limit, device_limit = await get_effective_limits(db, user_dict["id"])
    token = await create_session(db, user_dict["id"])

    return APIResponse.ok(
        LoginResponse(
            token=token,
            user=build_user_response(user_dict, node_limit, device_limit),
        )
    )
