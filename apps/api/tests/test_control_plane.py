"""Control plane: sessions, cluster scoping, the Promotion Service, locks, audit-first, SLA."""

from __future__ import annotations

import asyncio

import pytest
from starlette.websockets import WebSocketDisconnect

from app.db.base import AuditWriteError
from app.db.store import store
from app.models.decision import Decision, Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.services import promotion as promotion_service
from app.services import remediation, sla_worker
from tests.utils import auth, client, get_token

# ── Sessions ──


def test_logout_revokes_the_token():
    token = get_token("approver")
    h = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/v1/auth/me", headers=h).status_code == 200
    assert client.post("/api/v1/auth/logout", headers=h).status_code == 200
    assert client.get("/api/v1/auth/me", headers=h).status_code == 401
    # Another session of the same user is unaffected
    assert client.get("/api/v1/auth/me", headers=auth("approver")).status_code == 200


def test_refresh_retires_the_old_token():
    old = {"Authorization": f"Bearer {get_token('viewer')}"}
    new_token = client.post("/api/v1/auth/refresh", headers=old).json()["accessToken"]
    assert client.get("/api/v1/auth/me", headers=old).status_code == 401
    assert (
        client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {new_token}"}).status_code
        == 200
    )


def test_passwords_are_hashed():
    user = store.get_user_by_username("admin")
    stored = store.get_password_hash(user.id)
    assert stored and stored.startswith("scrypt$") and "demo-password" not in stored


# ── WebSocket ──


def test_websocket_requires_a_token():
    for url in ("/ws/live", "/ws/live?token=garbage"):
        with client.websocket_connect(url) as ws:
            with pytest.raises(WebSocketDisconnect) as e:
                ws.receive_json()
            assert e.value.code == 4401


def test_websocket_token_as_subprotocol():
    token = get_token("viewer")
    with client.websocket_connect("/ws/live", subprotocols=["twyn.bearer", token]) as ws:
        assert ws.accepted_subprotocol == "twyn.bearer"
        assert ws.receive_json()["type"] == "connection.established"


def test_websocket_closes_on_logout():
    from fastapi.testclient import TestClient

    from app.main import app

    token = get_token("viewer")
    with TestClient(app) as live, live.websocket_connect(f"/ws/live?token={token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "connection.established"
        live.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {token}"})
        with pytest.raises(WebSocketDisconnect) as e:
            ws.receive_json()
        assert e.value.code == 4401


# ── Cluster scoping ──


def _incident_on(cluster: str) -> str:
    res = client.post(
        "/api/v1/incidents",
        json={"service": "svc", "cluster": cluster, "severity": "P3"},
        headers=auth("admin"),
    )
    assert res.status_code == 201
    return res.json()["id"]


def test_users_only_see_their_clusters():
    us = _incident_on("prod-us-1")
    # The approver is limited to prod-eu-1
    approver = auth("approver")
    ids = [
        i["id"]
        for i in client.get("/api/v1/incidents?pageSize=100", headers=approver).json()["items"]
    ]
    assert us not in ids and ids
    assert client.get(f"/api/v1/incidents/{us}", headers=approver).status_code == 404
    assert client.post(f"/api/v1/incidents/{us}/cancel", headers=approver).status_code == 404
    # The admin can see both clusters
    assert client.get(f"/api/v1/incidents/{us}", headers=auth("admin")).status_code == 200


def test_cluster_api_is_scoped():
    store.add_user(
        store.get_user_by_username("approver").model_copy(update={"clusters": ["elsewhere"]})
    )
    h = auth("approver")
    assert client.get("/api/v1/clusters", headers=h).json() == []
    assert client.get("/api/v1/clusters/prod-eu-1/nodes", headers=h).status_code == 404
    names = {c["name"] for c in client.get("/api/v1/clusters", headers=auth("admin")).json()}
    assert names == {"prod-eu-1", "twin-eu-1"}  # the twin comes with its production cluster


# ── Roles on twin triggers ──


def test_viewers_cannot_trigger_dry_runs():
    assert (
        client.post("/api/v1/proposals/prop-009/dry-run", headers=auth("viewer")).status_code == 403
    )


# ── Dry-run as a background job ──


def test_dry_run_runs_as_a_job():
    from fastapi.testclient import TestClient

    from app.main import app

    # A client inside ``with`` keeps one event loop alive, so the background job can finish.
    with TestClient(app) as live:
        h = auth("approver")
        res = live.post("/api/v1/proposals/prop-009/dry-run", headers=h)
        assert res.status_code == 202
        assert res.json()["status"] == "running"
        live.portal.call(remediation.wait_for_jobs)
        assert live.get("/api/v1/proposals/prop-009/dry-run-result", headers=h).status_code == 200
        inc = live.get("/api/v1/incidents/inc-009", headers=h).json()
        assert inc["status"] in {"promoted", "awaiting_approval", "rejected"}


# ── Deployment lock ──


def test_two_fixes_cannot_change_one_deployment():
    proposal = store.get_proposal("prop-009")
    incident = store.get_incident("inc-009")
    key = promotion_service.deployment_key(proposal, incident)
    assert store.acquire_lock(key, "fix:someone-else", 60)
    res = client.post("/api/v1/proposals/prop-009/dry-run", headers=auth("approver"))
    assert res.status_code == 409
    assert "fix:someone-else" in res.json()["detail"]
    store.release_lock(key, "fix:someone-else")
    assert (
        client.post(
            "/api/v1/proposals/prop-009/dry-run?wait=true", headers=auth("approver")
        ).status_code
        == 200
    )
    assert store.get_lock_owner(key) is None  # released after the gate


def test_approval_waits_for_a_busy_deployment():
    proposal = store.get_proposal("prop-002")
    key = promotion_service.deployment_key(proposal, store.get_incident("inc-002"))
    store.acquire_lock(key, "fix:other", 60)
    res = client.post("/api/v1/decisions/dec-002/approve", headers=auth("approver"))
    assert res.status_code == 409
    assert store.get_decision("dec-002").verdict == Verdict.ESCALATED  # put back
    assert not store.list_promotions(decision_id="dec-002")


# ── The gate ──


def _forge(outcome: DryRunOutcome, tfs: float = 0.95) -> str:
    store.add_dry_run(
        DryRunResult(
            id="dr-forged",
            proposalId="prop-009",
            startedAt="2999-01-01T00:00:00+00:00",
            outcome=outcome,
            tfsAtDecision=tfs,
        )
    )
    store.add_decision(
        Decision(
            id="dec-forged",
            proposalId="prop-009",
            dryRunResultId="dr-forged",
            verdict=Verdict.AUTO_PROMOTED,
            tfsAtDecision=tfs,
            thresholdAtDecision=0.8,
            reason="forged",
            decidedAt="2999-01-01T00:00:00+00:00",
            decidedBy="system",
        )
    )
    return "dec-forged"


@pytest.mark.parametrize(
    "outcome,tfs", [(DryRunOutcome.MADE_WORSE, 0.95), (DryRunOutcome.CONFIRMED_FIX, 0.5)]
)
def test_promotion_service_rechecks_the_gate(outcome, tfs):
    with pytest.raises(promotion_service.PromotionRefused) as e:
        asyncio.run(promotion_service.promote(_forge(outcome, tfs)))
    assert e.value.status_code == 409
    assert not store.list_promotions(decision_id="dec-forged")


def test_valid_system_decision_promotes_once():
    did = _forge(DryRunOutcome.CONFIRMED_FIX)
    asyncio.run(promotion_service.promote(did))
    with pytest.raises(promotion_service.PromotionRefused):
        asyncio.run(promotion_service.promote(did))
    assert len(store.list_promotions(decision_id=did)) == 1


def test_escalated_decision_cannot_be_promoted_directly():
    with pytest.raises(promotion_service.PromotionRefused):
        asyncio.run(promotion_service.promote("dec-002"))


# ── Audit-first ──


def test_promotion_refused_when_audit_cannot_be_written(monkeypatch):
    def broken(entry):
        raise AuditWriteError("disk full")

    monkeypatch.setattr(store.target, "add_audit_entry", broken)
    res = client.post("/api/v1/decisions/dec-002/approve", headers=auth("approver"))
    assert res.status_code == 503
    assert not store.list_promotions(decision_id="dec-002")
    assert store.get_decision("dec-002").verdict == Verdict.ESCALATED


def test_applier_failure_marks_promotion_failed(monkeypatch):
    class Boom:
        async def apply(self, proposal, incident):
            raise RuntimeError("cluster said no")

    monkeypatch.setattr(promotion_service, "_applier", Boom())
    res = client.post("/api/v1/decisions/dec-002/approve", headers=auth("approver"))
    assert res.status_code == 502
    assert [p.status.value for p in store.list_promotions(decision_id="dec-002")] == ["failed"]


def test_audit_log_has_no_update_or_delete():
    for name in ("update_audit_entry", "delete_audit_entry", "remove_audit_entry"):
        assert not hasattr(store.target, name)
    entry = store.all_audit_entries()[0]
    with pytest.raises(AuditWriteError):
        store.add_audit_entry(entry)  # same id twice is refused, not overwritten


# ── SLA worker ──


def test_sla_worker_pages_each_overdue_escalation_once(monkeypatch):
    sent = []

    async def fake_send(body, url=""):
        sent.append(body)
        return True

    monkeypatch.setattr(sla_worker, "send_page", fake_send)
    first = asyncio.run(sla_worker.check_once())
    assert "dec-002" in first and sent
    assert all("SLA" in b["text"] for b in sent)
    assert asyncio.run(sla_worker.check_once()) == []  # never twice
    actions = {a.action for a in store.all_audit_entries("decision")}
    assert "escalation.sla_paged" in actions


def test_pager_posts_slack_compatible_json():
    import httpx

    got = {}

    def handler(request: httpx.Request) -> httpx.Response:
        got["json"] = request.read()
        return httpx.Response(200)

    real = httpx.AsyncClient

    class Patched(real):
        def __init__(self, *a, **k):
            super().__init__(*a, transport=httpx.MockTransport(handler), **k)

    httpx.AsyncClient = Patched
    try:
        ok = asyncio.run(sla_worker.send_page({"text": "hi"}, url="https://hooks.example/x"))
    finally:
        httpx.AsyncClient = real
    assert ok and b'"text"' in got["json"]


# ── Agent interface ──


def test_agent_reports_steps_and_a_proposal(monkeypatch):
    monkeypatch.setenv("TWYN_AGENT_TOKEN", "s3cret")
    agent = {"X-Twyn-Agent-Token": "s3cret"}
    inc = _incident_on("prod-eu-1")
    assert (
        client.post(f"/api/v1/incidents/{inc}/diagnosis/steps", json={"action": "x"}).status_code
        == 401
    )
    assert (
        client.post(
            f"/api/v1/incidents/{inc}/diagnosis/steps",
            json={"action": "x"},
            headers={"X-Twyn-Agent-Token": "wrong"},
        ).status_code
        == 401
    )
    step = client.post(
        f"/api/v1/incidents/{inc}/diagnosis/steps",
        json={"action": "Read pod logs", "observation": "OOMKilled"},
        headers=agent,
    )
    assert step.status_code == 201 and step.json()["step"] == 1
    prop = client.post(
        f"/api/v1/incidents/{inc}/proposals",
        headers=agent,
        json={
            "rootCause": "Memory limit too low",
            "confidence": 0.8,
            "actionType": "custom_script",
            "actionPayload": {"script": "x"},
            "twinnable": True,
        },
    )
    assert prop.status_code == 201
    assert prop.json()["twinnable"] is False  # policy marks custom_script non-twinnable
    detail = client.get(f"/api/v1/incidents/{inc}", headers=auth("admin")).json()
    assert detail["status"] == "proposal_ready"
    assert detail["diagnosis"]["reasoningTrace"][0]["observation"] == "OOMKilled"


# ── Recovery after a restart ──


def test_abandoned_dry_run_is_freed():
    proposal = store.get_proposal("prop-009")
    incident = store.get_incident("inc-009")
    key = asyncio.run(remediation.begin(proposal, incident, store.get_user_by_username("approver")))
    # The replica dies here: no job, and the lock eventually expires.
    assert asyncio.run(remediation.recover_abandoned_dry_runs()) == []  # lock still held
    store.release_lock(key, promotion_service.fix_owner(proposal))
    assert asyncio.run(remediation.recover_abandoned_dry_runs()) == ["inc-009"]
    assert store.get_incident("inc-009").status.value == "proposal_ready"
    assert "dry_run.abandoned" in {a.action for a in store.all_audit_entries("dry_run")}


def test_seeded_dry_run_without_a_start_record_is_left_alone():
    assert asyncio.run(remediation.recover_abandoned_dry_runs()) == []
    assert store.get_incident("inc-003").status.value == "dry_running"


def test_opening_incidents_needs_the_agent_token_or_an_operator(monkeypatch):
    body = {"service": "svc", "cluster": "prod-eu-1", "severity": "P3"}
    assert client.post("/api/v1/incidents", json=body).status_code == 401
    assert client.post("/api/v1/incidents", json=body, headers=auth("viewer")).status_code == 403
    monkeypatch.setenv("TWYN_AGENT_TOKEN", "alert-hook")
    hook = {"X-Twyn-Agent-Token": "alert-hook"}
    assert client.post("/api/v1/incidents", json=body, headers=hook).status_code == 201
    # An approver only opens incidents on their own clusters
    other = {**body, "cluster": "prod-us-1"}
    assert client.post("/api/v1/incidents", json=other, headers=auth("approver")).status_code == 403
