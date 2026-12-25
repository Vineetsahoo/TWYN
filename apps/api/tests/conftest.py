"""Reset the store to the demo seed before every test.

The suite runs on the in-memory store by default. Set ``TWYN_TEST_DATABASE_URL`` (for
example ``postgresql://twyn@localhost:5432/twyn_test``) to run it on a real database;
CI does both.
"""

from __future__ import annotations

import os

# Background workers stay off in tests; the tests drive them directly.
os.environ.setdefault("TWYN_RUN_SIMULATOR", "false")
os.environ.setdefault("TWYN_RUN_SLA_WORKER", "false")

import pytest  # noqa: E402

from app.db.seed import seed_all  # noqa: E402
from app.db.store import init_store  # noqa: E402

_url = os.getenv("TWYN_TEST_DATABASE_URL")
if _url:
    init_store(_url, migrate=True)


@pytest.fixture(autouse=True)
def setup_store():
    from app.api.v1 import auth

    auth._failures.clear()
    seed_all()
