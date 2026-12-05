import hashlib
import hmac
import secrets
from threading import BoundedSemaphore
from uuid import UUID

from fastapi import HTTPException, Request

from app.core import settings
from app.db import engine, execute, one

COOKIE = "rag_session"
scrypt_slot = BoundedSemaphore(1)


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    acquired = scrypt_slot.acquire(blocking=False)
    if not acquired:
        raise HTTPException(429, "Sign-in is busy. Try again shortly.")
    try:
        digest = hashlib.scrypt(
            password.encode(), salt=bytes.fromhex(salt), n=32768, r=8, p=1, maxmem=64 * 1024 * 1024
        )
    finally:
        scrypt_slot.release()
    return f"{salt}:{digest.hex()}"


def verify_password(password, stored):
    return hmac.compare_digest(password_hash(password, stored.split(":")[0]), stored)


def digest(token):
    key = settings().app_secret_key
    if not key or len(key.get_secret_value()) < 32:
        raise HTTPException(503, "Session configuration is unavailable")
    return hmac.digest(key.get_secret_value().encode(), token.encode(), "sha256").hex()


def rate_limit(conn, bucket, limit):
    row = one(
        conn,
        """
        INSERT INTO rate_limits VALUES (:bucket, now(), 1)
        ON CONFLICT (bucket) DO UPDATE SET
        hits = CASE WHEN rate_limits.window_start < now() - interval '1 minute'
                    THEN 1 ELSE rate_limits.hits + 1 END,
        window_start = CASE WHEN rate_limits.window_start < now() - interval '1 minute'
                            THEN now() ELSE rate_limits.window_start END RETURNING hits
    """,
        bucket=bucket,
    )
    return row["hits"] > limit


def issue(conn, response, user):
    token = secrets.token_urlsafe(32)
    execute(conn, "DELETE FROM sessions WHERE expires_at < now()")
    execute(
        conn,
        """
        INSERT INTO sessions VALUES (:token, :user, now() + interval '7 days')
    """,
        token=digest(token),
        user=user,
    )
    response.set_cookie(
        COOKIE,
        token,
        httponly=True,
        secure=settings().app_env != "development",
        samesite="strict",
        max_age=604800,
    )


def current_user(request: Request) -> UUID:
    token = request.cookies.get(COOKIE)
    if token and len(token) <= 64:
        with engine().begin() as conn:
            row = one(
                conn,
                "SELECT user_id FROM sessions WHERE token_hash=:hash AND expires_at > now()",
                hash=digest(token),
            )
            limited = row and rate_limit(conn, f"user:{row['user_id']}", 180)
        if limited:
            raise HTTPException(429, "Request limit reached")
        if row:
            return row["user_id"]
    raise HTTPException(401, "Sign in to continue")
