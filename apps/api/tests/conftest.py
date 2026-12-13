"""Reset the in-memory store to the demo seed before every test."""

from __future__ import annotations

import pytest

from app.db.seed import seed_all


@pytest.fixture(autouse=True)
def setup_store():
    seed_all()
