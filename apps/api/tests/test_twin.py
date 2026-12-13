"""Digital twin endpoints."""

from __future__ import annotations

from tests.utils import client, get_token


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
