"""Confirmed bugs that are not fixed yet, written as the behaviour we want.

Each one was reproduced. They sit in files the control-plane track owns, so they are recorded
here instead of being changed in passing. ``strict=True`` turns the suite red as soon as one is
fixed: delete its ``xfail`` line then, and the test guards the fix from there on.

``release_blocker`` marks the ones that let an unverified change reach production. They matter
once ``KubeProductionApplier`` replaces the record-only applier (handoff step 1).
"""

from __future__ import annotations

import pytest

from app.db.store import store
from app.models.incident import IncidentStatus
from app.services import remediation
from app.twin.fake import FakeDryRunner
from tests.test_sso import ISSUER, _sign_in, idp  # noqa: F401  (idp is a fixture)
from tests.utils import auth, client, get_token


def gap(why: str):
    return pytest.mark.xfail(strict=True, raises=AssertionError, reason=why)


def dry_run_009():
    res = client.post("/api/v1/proposals/prop-009/dry-run?wait=true", headers=auth("approver"))
    assert res.status_code == 200
    return store.get_incident("inc-009").status


# ── Unverified changes can reach production ──


@pytest.mark.release_blocker
@gap("remediation.py falls back to a TFS of 0.85, above the 0.80 threshold")
def test_a_twin_that_was_never_measured_is_not_trusted(monkeypatch):
    monkeypatch.setattr(store.target, "get_latest_tfs", lambda: None)
    assert dry_run_009() != IncidentStatus.PROMOTED


@pytest.mark.release_blocker
@gap("dry_run_and_decide never looks at the incident again after the dry-run")
def test_cancelling_during_a_dry_run_stops_the_promotion(monkeypatch):
    class CancelledMeanwhile(FakeDryRunner):
        async def run_dry_run(self, proposal, current_tfs):
            res = client.post("/api/v1/incidents/inc-009/cancel", headers=auth("approver"))
            assert res.status_code == 200
            return await super().run_dry_run(proposal, current_tfs)

    monkeypatch.setattr(remediation, "get_dry_runner", CancelledMeanwhile)
    assert dry_run_009() != IncidentStatus.PROMOTED


@pytest.mark.release_blocker
@gap("the gate reads proposal.twinnable, which is only computed when the proposal is created")
def test_blocking_an_action_type_applies_to_waiting_proposals():
    kind = store.get_proposal("prop-009").action_type.value
    body = {"escalationSlaMinutes": 15, "nonTwinnableActionTypes": [kind]}
    res = client.put("/api/v1/policies/escalation-rules", json=body, headers=auth())
    assert res.status_code == 200
    assert dry_run_009() != IncidentStatus.PROMOTED


@pytest.mark.release_blocker
@gap("PUT /policies/weights checks each weight but not their sum, and the score is clamped to 1")
def test_weights_must_add_up_to_one():
    w = dict.fromkeys(("traffic", "configParity", "dataFreshness", "stability"), 1)
    res = client.put("/api/v1/policies/weights", json={"weights": w}, headers=auth())
    assert res.status_code == 422, "a twin at 0.3 on every signal now scores 1.0"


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
