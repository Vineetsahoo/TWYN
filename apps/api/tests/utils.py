"""Shared test client and login helper."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app

REPO = Path(__file__).resolve().parents[3]

client = TestClient(app)


def get_token(username: str = "admin", password: str | None = None) -> str:
    res = client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password or settings.DEMO_PASSWORD},
    )
    assert res.status_code == 200, res.text
    return res.json()["accessToken"]


def auth(username: str = "admin") -> dict[str, str]:
    return {"Authorization": f"Bearer {get_token(username)}"}
