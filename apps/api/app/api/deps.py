"""FastAPI dependencies: current user, WebSocket user and role checks."""

from __future__ import annotations

from typing import Optional

from fastapi import Depends, HTTPException, WebSocket, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.security import decode_token
from app.db.store import store
from app.models.auth import User, UserRole

security = HTTPBearer()


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
) -> User:
    """Extract and validate the current user from the bearer token."""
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
    """Dependency factory: require the user to have one of the given roles."""

    async def _check(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Required role: {', '.join(r.value for r in roles)}",
            )
        return user

    return _check
