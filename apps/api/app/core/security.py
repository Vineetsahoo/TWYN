"""Passwords, JWT session tokens and token revocation."""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, status

try:
    import jwt

    JWTError = (jwt.PyJWTError, Exception)
except ImportError:
    from jose import JWTError, jwt  # type: ignore

from app.core.config import settings
from app.models.auth import TokenPayload, User, UserRole

ALGORITHM = "HS256"

# scrypt from the standard library: no native dependency, memory-hard.
_N, _R, _P = 2**14, 8, 1


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(password.encode(), salt=salt, n=_N, r=_R, p=_P, dklen=32)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return f"scrypt${_N}${_R}${_P}${b64(salt)}${b64(dk)}"


def verify_password(password: str, stored: str | None) -> bool:
    if not stored:
        return False
    try:
        scheme, n, r, p, salt, dk = stored.split("$")
        if scheme != "scrypt":
            return False
        expected = base64.b64decode(dk)
        got = hashlib.scrypt(
            password.encode(),
            salt=base64.b64decode(salt),
            n=int(n),
            r=int(r),
            p=int(p),
            dklen=len(expected),
        )
        return hmac.compare_digest(got, expected)
    except (ValueError, TypeError):
        return False


def create_access_token(user: User) -> str:
    """Create a JWT for a user. Each token has its own id (jti) so it can be revoked."""
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": user.id,
        "username": user.username,
        "role": user.role.value,
        "exp": int(expire.timestamp()),
        "iat": datetime.now(timezone.utc).timestamp(),
        "jti": uuid.uuid4().hex,
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=ALGORITHM)


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail)


def decode_token(token: str) -> TokenPayload:
    """Decode and validate a JWT token. Does not check revocation; see ``app.api.deps``."""
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
        return TokenPayload(
            sub=payload["sub"],
            username=payload["username"],
            role=UserRole(payload["role"]),
            exp=payload.get("exp"),
        )
    except JWTError as e:
        raise _unauthorized(f"Invalid token: {e}")


def token_issued_at(token: str) -> float:
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
    return float(payload.get("iat") or 0)


def token_id(token: str) -> tuple[str | None, float]:
    """The token's jti and expiry, from an already validated token."""
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
    return payload.get("jti"), float(payload.get("exp") or 0)
