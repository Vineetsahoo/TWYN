"""Authentication endpoints — PRD §7.1."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials

from app.api.deps import get_current_user, security
from app.core.config import settings
from app.core.events import event_bus
from app.core.security import create_access_token, hash_password, token_id, verify_password
from app.db.store import store
from app.models.auth import LoginRequest, TokenResponse, User

router = APIRouter(prefix="/auth", tags=["auth"])

_DUMMY_HASH = hash_password("twyn-timing-equaliser")


def _token_response(user: User) -> TokenResponse:
    return TokenResponse(
        accessToken=create_access_token(user),
        tokenType="bearer",
        expiresIn=settings.TOKEN_EXPIRE_MINUTES * 60,
    )


@router.post("/login", response_model=TokenResponse)
async def login(req: LoginRequest) -> TokenResponse:
    """Exchange a username and password for a session token."""
    user = store.get_user_by_username(req.username)
    # Verify against a dummy hash when the user is unknown, so timing doesn't reveal usernames.
    stored = store.get_password_hash(user.id) if user else None
    ok = verify_password(req.password, stored or _DUMMY_HASH)
    if not user or not stored or not ok:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid username or password")
    return _token_response(user)


@router.post("/refresh", response_model=TokenResponse)
async def refresh_token(
    current_user: User = Depends(get_current_user),
    credentials: HTTPAuthorizationCredentials = Depends(security),
) -> TokenResponse:
    """Swap the current token for a fresh one; the old one stops working."""
    jti, exp = token_id(credentials.credentials)
    if jti:
        store.revoke_token(jti, exp)
    return _token_response(current_user)


@router.post("/logout")
async def logout(
    current_user: User = Depends(get_current_user),
    credentials: HTTPAuthorizationCredentials = Depends(security),
) -> dict[str, str]:
    """End the session: this token is refused from now on, on every API replica."""
    jti, exp = token_id(credentials.credentials)
    if jti:
        store.revoke_token(jti, exp)
        await event_bus.publish("session.revoked", {"jti": jti})
    return {"message": f"Successfully logged out {current_user.username}"}


@router.get("/me", response_model=User)
async def get_me(current_user: User = Depends(get_current_user)) -> User:
    """Retrieve current user details, role, and permitted clusters."""
    return current_user
