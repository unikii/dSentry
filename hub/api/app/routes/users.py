import asyncio

from fastapi import APIRouter, Depends

from app.config import settings
from app.database import write_tx
from app.dependencies import get_current_session, get_current_user, get_db
from app.models.common import APIResponse, NamedResp
from app.models.user import UserDeleteRequest, UserResponse, UserUpdateRequest
from app.services.auth import hash_password, verify_password
from app.services.node import delete_user_cascade, get_effective_limits
from app.services.ratelimit import LoginRateLimiter
from app.services.session_service import revoke_all_sessions
from app.utils import build_user_response, normalize_username

router = APIRouter(prefix="/users", tags=["users"])

_pw_change_limiter = LoginRateLimiter(max_failures=5, window_seconds=15 * 60)


@router.get("/{user_id}", response_model=NamedResp("User", UserResponse), operation_id="get_user")
async def get_user(
    user_id: int,
    current_user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    if current_user_id != user_id:
        return APIResponse.fail("Forbidden", status=1)

    cursor = await db.execute("SELECT * FROM users WHERE id = ?", (user_id,))
    row = await cursor.fetchone()
    if row is None:
        return APIResponse.fail("User not found", status=1)

    user = dict(row)
    node_limit, device_limit = await get_effective_limits(db, user_id)
    return APIResponse.ok(build_user_response(user, node_limit, device_limit))


@router.patch("/{user_id}", response_model=NamedResp("User", UserResponse), operation_id="update_user")
async def update_user(
    user_id: int,
    body: UserUpdateRequest,
    session: tuple[int, str] = Depends(get_current_session),
    db=Depends(get_db),
):
    current_user_id, current_session_id = session
    if current_user_id != user_id:
        return APIResponse.fail("Forbidden", status=1)

    # Public instances are OAuth-only: a local password could never be used
    # to sign in, so refuse to create or change one.
    if body.password and settings.run_mode != "private":
        return APIResponse.fail(
            "Password sign-in is disabled in public mode; use your OAuth provider",
            status=1,
        )

    cursor = await db.execute("SELECT * FROM users WHERE id = ?", (user_id,))
    row = await cursor.fetchone()
    if row is None:
        return APIResponse.fail("User not found", status=1)
    user_row = dict(row)

    new_username: str | None = None
    if body.username:
        try:
            new_username = normalize_username(body.username)
        except ValueError:
            return APIResponse.fail("Invalid username", status=1)

    pw_hash: str | None = None
    if body.password:
        pw_key = str(user_id)
        if _pw_change_limiter.retry_after(pw_key) > 0:
            return APIResponse.fail("Too many failed password attempts, please try again later", status=1, notify=True)
        stored_hash = user_row.get("password_hash")
        if stored_hash:
            # Changing an existing password requires proving you know the
            # current one, so a stolen token alone cannot take over the account.
            if not body.current_password:
                return APIResponse.fail("Current password required to change password", status=1)
            valid = await asyncio.to_thread(verify_password, stored_hash, body.current_password)
            if not valid:
                _pw_change_limiter.record_failure(pw_key)
                return APIResponse.fail("Current password is incorrect", status=1)
        _pw_change_limiter.reset(pw_key)
        # Compute Argon2 hash BEFORE opening the SQLite write lock.
        pw_hash = await asyncio.to_thread(hash_password, body.password)

    updated_user: dict = user_row
    if new_username or pw_hash:
        async with write_tx(db):
            if new_username:
                cursor = await db.execute(
                    "SELECT id FROM users WHERE username = ? AND id != ?",
                    (new_username, user_id),
                )
                if await cursor.fetchone():
                    return APIResponse.fail("Username already taken", status=1)

            sets: list[str] = []
            args: list[object] = []
            if new_username:
                sets.append("username = ?")
                args.append(new_username)
            if pw_hash:
                sets.append("password_hash = ?")
                args.append(pw_hash)
            args.append(user_id)

            cursor = await db.execute(
                f"UPDATE users SET {', '.join(sets)} WHERE id = ? RETURNING *",
                args,
            )
            updated_row = await cursor.fetchone()
            if updated_row is not None:
                updated_user = dict(updated_row)

            if pw_hash:
                # Atomically invalidate every other issued session in the same tx.
                await revoke_all_sessions(
                    db, user_id, except_session=current_session_id, commit=False
                )

    node_limit, device_limit = await get_effective_limits(db, user_id)
    return APIResponse.ok(build_user_response(updated_user, node_limit, device_limit))


@router.delete("/{user_id}", response_model=NamedResp("Delete", dict), operation_id="delete_user")
async def delete_user(
    user_id: int,
    body: UserDeleteRequest,
    current_user_id: int = Depends(get_current_user),
    db=Depends(get_db),
):
    if settings.run_mode == "private":
        return APIResponse.fail("Account deletion is only available in public mode", status=1)

    if current_user_id != user_id:
        return APIResponse.fail("Forbidden", status=1)

    cursor = await db.execute("SELECT username FROM users WHERE id = ?", (user_id,))
    row = await cursor.fetchone()
    if row is None:
        return APIResponse.fail("User not found", status=1)

    try:
        confirm = normalize_username(body.username)
    except ValueError:
        return APIResponse.fail("Username does not match", status=1)

    if row["username"] != confirm:
        return APIResponse.fail("Username does not match", status=1)

    async with write_tx(db):
        result = await delete_user_cascade(db, user_id)

    return APIResponse.ok(result)
