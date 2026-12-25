"""The SQL store: migrations, append-only audit log, atomic locks and paging claims.

Runs on a throwaway SQLite file always, and on Postgres too when
``TWYN_TEST_DATABASE_URL`` points at one.
"""

from __future__ import annotations

import os

import pytest
import sqlalchemy as sa

from app.db.base import AuditWriteError
from app.db.sql import SqlStore
from app.db.store import run_migrations
from app.models.audit import AuditEntityType, AuditEntry

URLS = ["sqlite"]
if (os.getenv("TWYN_TEST_DATABASE_URL") or "").startswith("postgresql"):
    URLS.append(os.environ["TWYN_TEST_DATABASE_URL"])


@pytest.fixture(params=URLS)
def sql(request, tmp_path):
    url = f"sqlite:///{tmp_path / 'twyn.db'}" if request.param == "sqlite" else request.param
    run_migrations(url)
    s = SqlStore(url)
    s.reset()
    yield s
    s.reset()
    s.engine.dispose()


def _entry(i: str) -> AuditEntry:
    return AuditEntry(
        id=i,
        entityType=AuditEntityType.PROMOTION,
        entityId="p",
        actor="system",
        action="promotion.applied",
        timestamp="2026-01-01T00:00:00+00:00",
    )


def test_audit_rows_cannot_be_changed_or_deleted(sql):
    sql.add_audit_entry(_entry("a1"))
    with pytest.raises(sa.exc.DBAPIError):
        with sql.engine.begin() as c:
            c.execute(sa.text("UPDATE audit_entries SET action = 'tampered'"))
    with pytest.raises(sa.exc.DBAPIError):
        with sql.engine.begin() as c:
            c.execute(sa.text("DELETE FROM audit_entries"))
    assert sql.get_audit_entry("a1").action == "promotion.applied"
    with pytest.raises(AuditWriteError):
        sql.add_audit_entry(_entry("a1"))


def test_locks_are_exclusive_and_expire(sql):
    assert sql.acquire_lock("deploy:x", "a", 60)
    assert not sql.acquire_lock("deploy:x", "b", 60)
    assert sql.acquire_lock("deploy:x", "a", 60)  # the holder may refresh
    sql.release_lock("deploy:x", "b")  # not b's to release
    assert sql.get_lock_owner("deploy:x") == "a"
    sql.release_lock("deploy:x", "a")
    assert sql.acquire_lock("deploy:x", "b", -1)  # already expired
    assert sql.acquire_lock("deploy:x", "c", 60)


def test_paging_is_claimed_once(sql):
    assert sql.mark_paged("dec-1", "now")
    assert not sql.mark_paged("dec-1", "now")


def test_revoked_tokens(sql):
    assert not sql.is_token_revoked("j1")
    assert sql.revoke_token("j1", 4102444800) is True
    assert sql.revoke_token("j1", 4102444800) is False  # only the first caller wins
    assert sql.is_token_revoked("j1")


def test_user_accounts(sql):
    from app.db import store as store_mod
    from app.models.auth import UserRole
    from app.services import users as svc

    previous = store_mod.store.target
    store_mod.store.configure(sql)  # the service writes through the global store
    try:
        u = svc.create_user(
            "kim", "Kim", UserRole.VIEWER, ["prod-eu-1"], password="a-long-password"
        )
        assert sql.is_user_active(u.id) and [x.username for x in sql.list_users()] == ["kim"]
        sql.set_user_active(u.id, False)
        assert not sql.is_user_active(u.id)
        sql.link_sso_identity(u.id, "https://idp|abc")
        assert sql.get_user_by_sso_identity("https://idp|abc").id == u.id
        assert sql.sessions_valid_after(u.id) == 0
        sql.end_user_sessions(u.id, 1234.5)
        assert sql.sessions_valid_after(u.id) == 1234.5
    finally:
        store_mod.store.configure(previous)


def test_migrations_downgrade_cleanly(tmp_path):
    from alembic import command
    from alembic.config import Config

    url = f"sqlite:///{tmp_path / 'down.db'}"
    run_migrations(url)
    cfg = Config()
    cfg.set_main_option("script_location", "app/db/migrations")
    cfg.set_main_option("sqlalchemy.url", url)
    command.downgrade(cfg, "base")
    assert "incidents" not in sa.inspect(sa.create_engine(url)).get_table_names()
