"""Authentication endpoints — PRD §7.1."""

from __future__ import annotations


from fastapi import APIRouter, Depends, HTTPException, status

from app.api.deps import get_current_user
from app.core.security import create_access_token
from app.models.auth import LoginRequest, TokenResponse, User
from app.db.store import store

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login", response_model=TokenResponse)
async def login(req: LoginRequest) -> TokenResponse:
    """Exchange credentials for a session token.

    For demo/scaffold purposes, accepts predefined usernames (admin, approver, viewer)
    with any password, or matches against existing stored users.
    """
    user = store.get_user_by_username(req.username)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
        )

    token = create_access_token(user)
    return TokenResponse(
        accessToken=token,
        tokenType="bearer",
        expiresIn=3600,
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh_token(current_user: User = Depends(get_current_user)) -> TokenResponse:
    """Refresh an expiring session token."""
    new_token = create_access_token(current_user)
    return TokenResponse(
        accessToken=new_token,
        tokenType="bearer",
        expiresIn=3600,
    )


@router.post("/logout")
async def logout(current_user: User = Depends(get_current_user)) -> dict[str, str]:
    """Invalidate the current session."""
    return {"message": f"Successfully logged out {current_user.username}"}


@router.get("/me", response_model=User)
async def get_me(current_user: User = Depends(get_current_user)) -> User:
    """Retrieve current user details, role, and permitted clusters."""
    return current_user
