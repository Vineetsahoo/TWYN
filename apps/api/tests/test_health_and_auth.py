"""Health probes and authentication."""

from __future__ import annotations

from app.core.config import settings
from tests.utils import client


def test_health_probes():
    r1 = client.get("/healthz")
    assert r1.status_code == 200
    assert r1.json()["status"] == "ok"

    r2 = client.get("/readyz")
    assert r2.status_code == 200
    assert r2.json()["status"] == "ready"


def test_auth_flow():
    # Login admin
    res = client.post("/api/v1/auth/login", json={"username": "admin", "password": settings.DEMO_PASSWORD})
    assert res.status_code == 200
    data = res.json()
    assert "accessToken" in data
    token = data["accessToken"]

    # Get current user profile
    me_res = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me_res.status_code == 200
    assert me_res.json()["username"] == "admin"
    assert me_res.json()["role"] == "admin"

    # Invalid user login
    fail_res = client.post("/api/v1/auth/login", json={"username": "nonexistent", "password": "123"})
    assert fail_res.status_code == 401

    # Wrong password for a real user
    wrong = client.post("/api/v1/auth/login", json={"username": "admin", "password": "nope"})
    assert wrong.status_code == 401
