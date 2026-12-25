"""Confirmed bugs that are not fixed yet, written as the behaviour we want.

Each one was reproduced. They sit in files the control-plane track owns, so they are recorded
here instead of being changed in passing. ``strict=True`` turns the suite red as soon as one is
fixed: delete its ``xfail`` line then, and the test guards the fix from there on.
"""

from __future__ import annotations

import pytest

from app.db.store import store
from tests.test_sso import ISSUER, _sign_in, idp  # noqa: F401  (idp is a fixture)
from tests.utils import auth, client, get_token


def gap(why: str):
    return pytest.mark.xfail(strict=True, raises=AssertionError, reason=why)


# ── Access that should have ended, or never started ──


@gap("the live feed checks the user only when the socket opens")
def test_a_deactivated_user_stops_receiving_the_live_feed():
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect

    from app.main import app

    token, admin = get_token("viewer"), auth("admin")
    with TestClient(app) as live, live.websocket_connect(f"/ws/live?token={token}") as ws:
        ws.receive_json()
        off = live.patch("/api/v1/users/user-viewer-1", json={"active": False}, headers=admin)
        assert off.status_code == 200
        body = {"service": "svc", "cluster": "prod-eu-1"}
        live.post("/api/v1/incidents", json=body, headers=admin)
        try:
            got = ws.receive_json()["type"]
        except WebSocketDisconnect:
            got = "closed"
        assert got == "closed"


@gap("without TWYN_OIDC_ALLOWED_DOMAINS an unverified name is enough to link a local account")
@pytest.mark.parametrize("sync_roles", ["true", "false"])
def test_sso_cannot_take_over_a_local_account_by_name(idp, monkeypatch, sync_roles):  # noqa: F811
    """With role sync the real admin is demoted; without it the stranger becomes the admin."""
    monkeypatch.setenv("TWYN_OIDC_ALLOWED_DOMAINS", "")
    monkeypatch.setenv("TWYN_OIDC_SYNC_ROLES", sync_roles)
    idp.claims = {"sub": "a-stranger", "preferred_username": "admin"}
    _sign_in(idp)
    assert store.get_user_by_sso_identity(f"{ISSUER}|a-stranger") != store.get_user("user-admin-1")
    assert store.get_user("user-admin-1").role.value == "admin"


# ── Wrong information ──


@gap("readyz answers 200 when degraded, so Kubernetes keeps sending traffic")
def test_a_degraded_replica_is_not_ready(monkeypatch):
    monkeypatch.setattr(store.target, "ping", lambda: False)
    assert client.get("/readyz").status_code == 503


@gap("GET /twin/status returns the current time as lastResyncAt")
def test_last_resync_time_is_real():
    h = auth("viewer")
    seen = {client.get("/api/v1/twin/status", headers=h).json()["lastResyncAt"] for _ in range(2)}
    assert len(seen) == 1, "no resync happened between the two calls"


@gap("the rollback record counts as another promotion")
def test_rolling_back_does_not_dilute_the_bad_promotion_rate():
    h = auth("approver")
    before = client.get("/api/v1/metrics/bad-promotion-rate", headers=h).json()
    promo = next(p for p in store.list_promotions() if p.status.value == "applied")
    client.post(f"/api/v1/promotions/{promo.id}/rollback", headers=h)
    after = client.get("/api/v1/metrics/bad-promotion-rate", headers=h).json()
    assert after["badPromotions"] == before["badPromotions"] + 1
    assert after["totalPromotions"] == before["totalPromotions"]


@gap("overriding to rejected leaves the fix applied but marks the incident rejected")
def test_a_fix_in_production_cannot_be_marked_rejected():
    res = client.post(
        "/api/v1/decisions/dec-001/override",
        json={"verdict": "rejected", "reason": "changed my mind"},
        headers=auth(),
    )
    applied = [p for p in store.list_promotions("dec-001") if p.status.value == "applied"]
    assert res.status_code == 409 or not applied


@gap("a page the webhook never accepted is still marked as paged, so nobody retries it")
def test_a_failed_page_is_tried_again(monkeypatch):
    import asyncio

    from app.services import sla_worker

    async def webhook_down(body, url=""):
        return False

    monkeypatch.setattr(sla_worker, "send_page", webhook_down)
    first = asyncio.run(sla_worker.check_once())
    assert first and asyncio.run(sla_worker.check_once()) == first
