"""JWT authentication middleware and dependencies."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import Depends, HTTPException, WebSocket, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

try:
    import jwt
    JWTError = (jwt.PyJWTError, Exception)
except ImportError:
    from jose import JWTError, jwt  # type: ignore

from app.config import settings
from app.models.auth import TokenPayload, User, UserRole
from app.store import store

ALGORITHM = "HS256"
security = HTTPBearer()


def create_access_token(user: User) -> str:
    """Create a JWT access token for a user."""
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": user.id,
        "username": user.username,
        "role": user.role.value,
        "exp": int(expire.timestamp()),
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=ALGORITHM)


def decode_token(token: str) -> TokenPayload:
    """Decode and validate a JWT token."""
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[ALGORITHM])
        return TokenPayload(
            sub=payload["sub"],
            username=payload["username"],
            role=UserRole(payload["role"]),
            exp=payload.get("exp"),
        )
    except JWTError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token: {e}",
        )


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
) -> User:
    """FastAPI dependency — extract and validate the current user from the bearer token."""
    token_data = decode_token(credentials.credentials)
    user = store.get_user(token_data.sub)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
        )
    return user


async def get_ws_user(websocket: WebSocket) -> Optional[User]:
    """Extract user from WebSocket query params (token=...)."""
    token = websocket.query_params.get("token")
    if not token:
        return None
    try:
        token_data = decode_token(token)
        return store.get_user(token_data.sub)
    except HTTPException:
        return None


def require_role(*roles: UserRole):
    """FastAPI dependency factory — require the user to have one of the specified roles."""

    async def _check(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Required role: {', '.join(r.value for r in roles)}",
            )
        return user

    return _check
