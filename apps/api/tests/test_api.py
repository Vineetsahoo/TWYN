"""Automated verification suite for Twyn FastAPI backend."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.seed import seed_all

client = TestClient(app)


@pytest.fixture(autouse=True)
def setup_store():
    seed_all()


def get_token(username: str = "admin") -> str:
    res = client.post("/api/v1/auth/login", json={"username": username, "password": "any"})
    assert res.status_code == 200
    return res.json()["accessToken"]


def test_health_probes():
    r1 = client.get("/healthz")
    assert r1.status_code == 200
    assert r1.json()["status"] == "ok"

    r2 = client.get("/readyz")
    assert r2.status_code == 200
    assert r2.json()["status"] == "ready"


def test_auth_flow():
    # Login admin
    res = client.post("/api/v1/auth/login", json={"username": "admin", "password": "any"})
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


def test_incidents_endpoints():
    token = get_token("viewer")
    headers = {"Authorization": f"Bearer {token}"}

    # List incidents
    res = client.get("/api/v1/incidents", headers=headers)
    assert res.status_code == 200
    data = res.json()
    assert "items" in data
    assert data["total"] >= 10

    # Get specific incident
    first_id = data["items"][0]["id"]
    detail_res = client.get(f"/api/v1/incidents/{first_id}", headers=headers)
    assert detail_res.status_code == 200
    assert detail_res.json()["id"] == first_id

    # Create new incident
    create_res = client.post(
        "/api/v1/incidents",
        json={
            "service": "checkout-svc",
            "cluster": "prod-eu-1",
            "severity": "P1",
            "triggerSource": "alert",
        },
    )
    assert create_res.status_code == 201
    created_id = create_res.json()["id"]

    # Cancel incident (requires approver or admin)
    approver_token = get_token("approver")
    cancel_res = client.post(
        f"/api/v1/incidents/{created_id}/cancel",
        headers={"Authorization": f"Bearer {approver_token}"},
    )
    assert cancel_res.status_code == 200
    assert cancel_res.json()["status"] == "rejected"


def test_twin_endpoints():
    token = get_token("viewer")
    headers = {"Authorization": f"Bearer {token}"}

    # Status
    status_res = client.get("/api/v1/twin/status", headers=headers)
    assert status_res.status_code == 200
    assert "tfs" in status_res.json()
    assert "components" in status_res.json()

    # Fidelity history
    history_res = client.get("/api/v1/twin/fidelity-history?limit=10", headers=headers)
    assert history_res.status_code == 200
    assert len(history_res.json()) <= 10

    # Resync
    resync_res = client.post("/api/v1/twin/resync", headers=headers)
    assert resync_res.status_code == 200
    assert resync_res.json()["status"] == "resync_completed"

    # Drift report
    drift_res = client.get("/api/v1/twin/drift-report", headers=headers)
    assert drift_res.status_code == 200
    assert "driftSources" in drift_res.json()


def test_decisions_and_approval_flow():
    # Find an escalated decision
    admin_token = get_token("admin")
    headers = {"Authorization": f"Bearer {admin_token}"}

    decisions_res = client.get("/api/v1/decisions?verdict=escalated", headers=headers)
    assert decisions_res.status_code == 200
    escalated = decisions_res.json()["items"]
    assert len(escalated) > 0

    target_id = escalated[0]["id"]

    # Viewer role cannot approve (403)
    viewer_token = get_token("viewer")
    forbidden_res = client.post(
        f"/api/v1/decisions/{target_id}/approve",
        headers={"Authorization": f"Bearer {viewer_token}"},
    )
    assert forbidden_res.status_code == 403

    # Approver approves
    approver_token = get_token("approver")
    approve_res = client.post(
        f"/api/v1/decisions/{target_id}/approve",
        headers={"Authorization": f"Bearer {approver_token}"},
    )
    assert approve_res.status_code == 200
    assert approve_res.json()["verdict"] == "auto_promoted"


def test_policy_and_audit():
    admin_token = get_token("admin")
    admin_headers = {"Authorization": f"Bearer {admin_token}"}

    # Get active policy
    policy_res = client.get("/api/v1/policies", headers=admin_headers)
    assert policy_res.status_code == 200
    assert "tfsThreshold" in policy_res.json()

    # Update threshold
    update_res = client.put(
        "/api/v1/policies/tfs-threshold",
        json={"tfsThreshold": 0.85, "reason": "Tightening risk gate"},
        headers=admin_headers,
    )
    assert update_res.status_code == 200
    assert update_res.json()["tfsThreshold"] == 0.85

    # Check audit log
    audit_res = client.get("/api/v1/audit-log", headers=admin_headers)
    assert audit_res.status_code == 200
    assert audit_res.json()["total"] > 0

    # Test audit export
    json_export = client.get("/api/v1/audit-log/export?format=json", headers=admin_headers)
    assert json_export.status_code == 200

    csv_export = client.get("/api/v1/audit-log/export?format=csv", headers=admin_headers)
    assert csv_export.status_code == 200
    assert "text/csv" in csv_export.headers["content-type"]


def test_metrics_endpoints():
    token = get_token("viewer")
    headers = {"Authorization": f"Bearer {token}"}

    res_mttr = client.get("/api/v1/metrics/mttr", headers=headers)
    assert res_mttr.status_code == 200
    assert "twynGateMinutes" in res_mttr.json()

    res_bad = client.get("/api/v1/metrics/bad-promotion-rate", headers=headers)
    assert res_bad.status_code == 200

    res_attack = client.get("/api/v1/metrics/attack-catch-rate", headers=headers)
    assert res_attack.status_code == 200
    assert res_attack.json()["catchRatePercentage"] > 90.0

    res_interruption = client.get("/api/v1/metrics/human-interruption-rate", headers=headers)
    assert res_interruption.status_code == 200
