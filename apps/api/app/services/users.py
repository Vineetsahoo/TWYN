"""Creating and changing user accounts. Used by the Users API, the CLI and single sign-on."""

from __future__ import annotations

import re
import secrets
import time
import uuid
from typing import Optional

from app.core.security import hash_password
from app.db.store import store
from app.models.audit import AuditEntityType
from app.models.auth import User, UserRole
from app.services.audit import try_write_audit, write_audit

USERNAME = re.compile(r"^[a-z0-9][a-z0-9._@-]{1,63}$")
MIN_PASSWORD = 12


class UserError(ValueError):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def check_password(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise UserError(422, f"Passwords need at least {MIN_PASSWORD} characters")


def _public(user: User) -> dict:
    return {**user.model_dump(by_alias=True), "active": store.is_user_active(user.id)}


def create_user(
    username: str,
    display_name: str,
    role: UserRole,
    clusters: list[str],
    password: Optional[str] = None,
    actor: Optional[User] = None,
) -> User:
    """Create a user. ``password`` None means sign-in only through single sign-on."""
    username = username.strip().lower()
    if not USERNAME.match(username):
        raise UserError(422, "Usernames are 2-64 characters: a-z, 0-9, . _ @ -")
    if store.get_user_by_username(username):
        raise UserError(409, f"User {username} already exists")
    if password is not None:
        check_password(password)
    user = User(
        id=f"user-{uuid.uuid4().hex[:10]}",
        username=username,
        displayName=display_name.strip() or username,
        role=role,
        clusters=sorted(set(clusters)),
    )
    write_audit(
        AuditEntityType.USER, user.id, "user.created", actor, after=user.model_dump(by_alias=True)
    )
    store.add_user(user, hash_password(password) if password else None)
    return user


def update_user(
    user: User,
    actor: User,
    display_name: Optional[str] = None,
    role: Optional[UserRole] = None,
    clusters: Optional[list[str]] = None,
    active: Optional[bool] = None,
) -> User:
    before = _public(user)
    changes: dict = {}
    if display_name is not None:
        changes["display_name"] = display_name.strip() or user.username
    if role is not None:
        changes["role"] = role
    if clusters is not None:
        changes["clusters"] = sorted(set(clusters))
    updated = user.model_copy(update=changes)
    if user.id == actor.id and ((role is not None and role != UserRole.ADMIN) or active is False):
        raise UserError(409, "You can't remove your own admin access; ask another admin")
    if (role not in (None, UserRole.ADMIN) or active is False) and user.role == UserRole.ADMIN:
        admins = [
            u for u in store.list_users() if u.role == UserRole.ADMIN and store.is_user_active(u.id)
        ]
        if len(admins) <= 1:
            raise UserError(409, "This is the last active admin")
    write_audit(
        AuditEntityType.USER,
        user.id,
        "user.updated",
        actor,
        before=before,
        after={
            **updated.model_dump(by_alias=True),
            "active": before["active"] if active is None else active,
        },
    )
    store.add_user(updated)
    if active is not None:
        store.set_user_active(user.id, active)
        if not active:
            store.end_user_sessions(user.id, time.time())
    return updated


def set_password(user: User, password: str, actor: Optional[User]) -> None:
    """Set a password and end every existing session of that user."""
    check_password(password)
    write_audit(
        AuditEntityType.USER,
        user.id,
        "user.password_set",
        actor,
        after={"userId": user.id, "by": actor.username if actor else "cli"},
    )
    store.add_user(user, hash_password(password))
    store.end_user_sessions(user.id, time.time())


def generate_password() -> str:
    return secrets.token_urlsafe(18)


def provision_sso_user(
    subject: str,
    username: str,
    display_name: str,
    role: UserRole,
    clusters: list[str],
    update_role: bool,
) -> User:
    """Find or create the user for a single sign-on identity; refresh role from the provider."""
    user = store.get_user_by_sso_identity(subject)
    if user is None:
        existing = store.get_user_by_username(username.lower())
        if existing:
            # An account with this username exists already: link it rather than duplicate it.
            user = existing
            store.link_sso_identity(user.id, subject)
            try_write_audit(
                AuditEntityType.USER,
                user.id,
                "user.sso_linked",
                "system",
                after={"subject": subject},
            )
        else:
            safe = (
                re.sub(r"[^a-z0-9._@-]", "-", username.lower())[:64]
                or f"sso-{uuid.uuid4().hex[:8]}"
            )
            user = create_user(safe, display_name, role, clusters, password=None)
            store.link_sso_identity(user.id, subject)
            return user
    if update_role and (user.role != role or sorted(user.clusters) != sorted(clusters)):
        updated = user.model_copy(update={"role": role, "clusters": sorted(set(clusters))})
        try_write_audit(
            AuditEntityType.USER,
            user.id,
            "user.sso_role_synced",
            "system",
            before=user.model_dump(by_alias=True),
            after=updated.model_dump(by_alias=True),
        )
        store.add_user(updated)
        user = updated
    return user


def public_view(user: User) -> dict:
    return _public(user)
