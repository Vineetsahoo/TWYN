"""The store every module imports: ``from app.db.store import store``.

``TWYN_DATABASE_URL`` (or ``DATABASE_URL``) unset: in-memory store, nothing persists.
Set it to ``postgresql://user:pass@host:5432/db`` for Postgres. On startup the API runs the
Alembic migrations unless ``TWYN_DB_AUTO_MIGRATE=false``.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Optional

from app.db.base import BaseStore
from app.db.memory import MemoryStore

logger = logging.getLogger(__name__)


def database_url() -> Optional[str]:
    return os.getenv("TWYN_DATABASE_URL") or os.getenv("DATABASE_URL") or None


def run_migrations(url: str) -> None:
    from alembic import command
    from alembic.config import Config

    root = Path(__file__).resolve().parent
    cfg = Config()
    cfg.set_main_option("script_location", str(root / "migrations"))
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
    cfg.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    command.upgrade(cfg, "head")


def _same_db(a: str, b: str) -> bool:
    norm = lambda u: u.replace("postgresql+psycopg://", "postgresql://")  # noqa: E731
    return norm(a) == norm(b)


class _StoreProxy:
    """Forwards to the configured backend, so modules can import ``store`` at import time."""

    def __init__(self) -> None:
        self._target: BaseStore = MemoryStore()

    def configure(self, target: BaseStore) -> BaseStore:
        self._target = target
        return target

    @property
    def target(self) -> BaseStore:
        return self._target

    def __getattr__(self, name: str) -> Any:
        return getattr(self._target, name)


store: Any = _StoreProxy()


def init_store(url: Optional[str] = None, migrate: Optional[bool] = None) -> BaseStore:
    """Point ``store`` at the backend named by ``url`` (default: the environment)."""
    url = url if url is not None else database_url()
    if not url:
        logger.info("Store: in-memory (set TWYN_DATABASE_URL for Postgres)")
        return store.target  # keep what is there (tests seed it before startup)
    current = store.target
    if getattr(current, "url", None) and _same_db(current.url, url):
        return current

    from app.db.sql import SqlStore

    if migrate is None:
        migrate = os.getenv("TWYN_DB_AUTO_MIGRATE", "true").lower() != "false"
    if migrate:
        run_migrations(url)
    logger.info("Store: SQL (%s)", url.split("@")[-1])
    return store.configure(SqlStore(url))
