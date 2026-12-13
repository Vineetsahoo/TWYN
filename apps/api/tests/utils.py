"""Shared test client and login helper."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def get_token(username: str = "admin") -> str:
    res = client.post("/api/v1/auth/login", json={"username": username, "password": "any"})
    assert res.status_code == 200
    return res.json()["accessToken"]
