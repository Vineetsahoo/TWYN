"""Authentication endpoints — PRD §7.1."""

from __future__ import annotations

import time
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Cookie, Depends, HTTPException, Query, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from fastapi.security import HTTPAuthorizationCredentials

from app.api.deps import get_current_user, security
from app.core.config import settings
from app.core import oidc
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


MAX_FAILURES = 10
FAILURE_WINDOW = 15 * 60
# shortcut: counted per API replica, so N replicas allow N times as many guesses;
# move the counter to Redis if that matters.
_failures: dict[str, list[float]] = {}


def _recent_failures(username: str, now: float) -> list[float]:
    recent = [t for t in _failures.get(username, []) if now - t < FAILURE_WINDOW]
    _failures[username] = recent
    return recent


@router.post("/login", response_model=TokenResponse)
async def login(req: LoginRequest) -> TokenResponse:
    """Exchange a username and password for a session token."""
    now = time.monotonic()
    if len(_recent_failures(req.username, now)) >= MAX_FAILURES:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "Too many failed sign-ins. Try again in 15 minutes."
        )
    user = store.get_user_by_username(req.username)
    # Verify against a dummy hash when the user is unknown, so timing doesn't reveal usernames.
    stored = store.get_password_hash(user.id) if user else None
    ok = verify_password(req.password, stored or _DUMMY_HASH)
    if not user or not stored or not ok or not store.is_user_active(user.id):
        _failures[req.username].append(now)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid username or password")
    _failures.pop(req.username, None)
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


# ── Single sign-on (OpenID Connect) ──


class SsoConfig(BaseModel):
    enabled: bool
    providerName: str


class SsoExchange(BaseModel):
    code: str


@router.get("/sso/config", response_model=SsoConfig)
async def sso_config() -> SsoConfig:
    s = oidc.oidc_settings()
    return SsoConfig(enabled=s.enabled, providerName=s.provider_name)


def _to_web(s: oidc.OidcSettings, fragment: str) -> RedirectResponse:
    r = RedirectResponse(f"{s.web_url}/login#{fragment}", status_code=status.HTTP_302_FOUND)
    r.delete_cookie(oidc.STATE_COOKIE, path="/api/v1/auth/sso")
    return r


@router.get("/sso/login")
async def sso_login(returnTo: Optional[str] = Query(None)) -> RedirectResponse:
    s = oidc.oidc_settings()
    if not s.enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Single sign-on isn't configured")
    try:
        start = await oidc.start_login(s, returnTo)
    except oidc.SsoError as e:
        return _to_web(s, f"sso_error={quote(str(e))}")
    r = RedirectResponse(start.url, status_code=status.HTTP_302_FOUND)
    r.set_cookie(
        oidc.STATE_COOKIE, start.cookie, max_age=oidc.STATE_SECONDS, httponly=True,
        secure=s.redirect_uri.startswith("https://"), samesite="lax", path="/api/v1/auth/sso",
    )
    return r


@router.get("/sso/callback")
async def sso_callback(
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    error_description: Optional[str] = None,
    twyn_sso: Optional[str] = Cookie(None),
) -> RedirectResponse:
    from app.services import users as user_service

    s = oidc.oidc_settings()
    if not s.enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Single sign-on isn't configured")
    try:
        if error:
            raise oidc.SsoError(error_description or f"The sign-in provider said: {error}")
        st = oidc.read_state(twyn_sso, state or "")
        claims = await oidc.finish_login(s, code or "", st)
        person = oidc.map_claims(s, claims)
        known = store.get_user_by_sso_identity(person.subject) or store.get_user_by_username(
            person.username
        )
        if not known and not s.auto_create:
            raise oidc.SsoError("You don't have a Twyn account yet; ask an admin to add you")
        user = user_service.provision_sso_user(
            person.subject, person.username, person.display_name, person.role,
            person.clusters, update_role=s.sync_roles,
        )
        if not store.is_user_active(user.id):
            raise oidc.SsoError("This account is deactivated")
    except oidc.SsoError as e:
        return _to_web(s, f"sso_error={quote(str(e))}")
    return _to_web(s, f"sso_code={oidc.one_time_code(user.id)}&returnTo={quote(st['returnTo'])}")


@router.post("/sso/exchange", response_model=TokenResponse)
async def sso_exchange(body: SsoExchange) -> TokenResponse:
    """Trade the one-time code from the sign-in redirect for a session token."""
    try:
        user_id, jti, exp = oidc.read_code(body.code)
    except oidc.SsoError as e:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, str(e))
    if not store.revoke_token(jti, exp):  # single use, even with two racing requests
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign-in link already used")
    user = store.get_user(user_id)
    if not user or not store.is_user_active(user.id):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "This account is deactivated")
    return _token_response(user)
