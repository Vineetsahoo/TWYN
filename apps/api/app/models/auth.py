"""Auth models — users, tokens, login."""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class UserRole(str, Enum):
    ADMIN = "admin"
    APPROVER = "approver"
    VIEWER = "viewer"


class User(BaseModel):
    id: str
    username: str
    display_name: str = Field(alias="displayName")
    role: UserRole
    clusters: list[str] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    access_token: str = Field(alias="accessToken")
    token_type: str = Field(default="bearer", alias="tokenType")
    expires_in: int = Field(alias="expiresIn")

    model_config = {"populate_by_name": True}


class TokenPayload(BaseModel):
    sub: str  # user id
    username: str
    role: UserRole
    exp: Optional[int] = None
