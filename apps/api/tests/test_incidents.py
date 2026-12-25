"""Incident endpoints."""

from __future__ import annotations

from tests.utils import auth, client, get_token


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
        headers=auth("approver"),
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
