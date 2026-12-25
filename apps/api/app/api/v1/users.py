"""User accounts (admin only), and changing your own password."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field

from app.api.deps import get_current_user, require_role, security
from app.core.config import settings
from app.core.security import create_access_token, verify_password
from app.db.base import AuditWriteError
from app.db.store import store
from app.models.auth import TokenResponse, User, UserRole
from app.services import users as user_service

router = APIRouter(tags=["users"])
admin_only = require_role(UserRole.ADMIN)


class UserView(User):
    active: bool = True


class CreateUser(BaseModel):
    username: str
    display_name: str = Field("", alias="displayName")
    role: UserRole = UserRole.VIEWER
    clusters: list[str] = Field(default_factory=list)
    # Leave out for a single-sign-on-only account, or set generate to get a one-time password.
    password: Optional[str] = None
    generate_password: bool = Field(False, alias="generatePassword")

    model_config = {"populate_by_name": True}


class CreatedUser(BaseModel):
    user: UserView
    # Only when generatePassword was set: shown once, never stored in clear.
    password: Optional[str] = None


class UpdateUser(BaseModel):
    display_name: Optional[str] = Field(None, alias="displayName")
    role: Optional[UserRole] = None
    clusters: Optional[list[str]] = None
    active: Optional[bool] = None

    model_config = {"populate_by_name": True}


class SetPassword(BaseModel):
    password: Optional[str] = None
    generate: bool = False


class ChangeOwnPassword(BaseModel):
    current_password: str = Field(..., alias="currentPassword")
    new_password: str = Field(..., alias="newPassword")

    model_config = {"populate_by_name": True}


def _err(e: Exception) -> HTTPException:
    if isinstance(e, user_service.UserError):
        return HTTPException(e.status_code, e.detail)
    if isinstance(e, AuditWriteError):
        return HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"Audit log unavailable: {e}")
    raise e


def _view(u: User) -> UserView:
    return UserView(**user_service.public_view(u))


def _get(user_id: str) -> User:
    u = store.get_user(user_id)
    if not u:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"User {user_id} not found")
    return u


@router.get("/users", response_model=list[UserView])
async def list_users(_: User = Depends(admin_only)) -> list[UserView]:
    return [_view(u) for u in store.list_users()]


@router.post("/users", response_model=CreatedUser, status_code=status.HTTP_201_CREATED)
async def create_user(body: CreateUser, admin: User = Depends(admin_only)) -> CreatedUser:
    password = user_service.generate_password() if body.generate_password else body.password
    try:
        u = user_service.create_user(
            body.username, body.display_name, body.role, body.clusters, password, actor=admin
        )
    except (user_service.UserError, AuditWriteError) as e:
        raise _err(e)
    return CreatedUser(user=_view(u), password=password if body.generate_password else None)


@router.patch("/users/{user_id}", response_model=UserView)
async def update_user(
    user_id: str, body: UpdateUser, admin: User = Depends(admin_only)
) -> UserView:
    try:
        u = user_service.update_user(
            _get(user_id), admin, body.display_name, body.role, body.clusters, body.active
        )
    except (user_service.UserError, AuditWriteError) as e:
        raise _err(e)
    return _view(u)


@router.post("/users/{user_id}/password", response_model=CreatedUser)
async def reset_password(
    user_id: str, body: SetPassword, admin: User = Depends(admin_only)
) -> CreatedUser:
    """Set or generate a password; the user's existing sessions end."""
    target = _get(user_id)
    password = user_service.generate_password() if body.generate else body.password
    if not password:
        raise HTTPException(422, "Give a password or set generate")
    try:
        user_service.set_password(target, password, admin)
    except (user_service.UserError, AuditWriteError) as e:
        raise _err(e)
    return CreatedUser(user=_view(target), password=password if body.generate else None)


@router.post("/auth/password", response_model=TokenResponse)
async def change_own_password(
    body: ChangeOwnPassword,
    me: User = Depends(get_current_user),
    credentials: HTTPAuthorizationCredentials = Depends(security),
) -> TokenResponse:
    """Change your own password. Every session ends, so a fresh token comes back."""
    if not verify_password(body.current_password, store.get_password_hash(me.id)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Current password is wrong")
    try:
        user_service.set_password(me, body.new_password, me)
    except (user_service.UserError, AuditWriteError) as e:
        raise _err(e)
    return TokenResponse(
        accessToken=create_access_token(me),
        tokenType="bearer",
        expiresIn=settings.TOKEN_EXPIRE_MINUTES * 60,
    )
