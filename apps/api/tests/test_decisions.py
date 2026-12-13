"""Decisions and the human approval flow."""

from __future__ import annotations

from tests.utils import client, get_token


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
