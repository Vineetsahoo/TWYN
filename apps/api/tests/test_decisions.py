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


def test_list_promotions_by_decision_and_rollback():
    headers = {"Authorization": f"Bearer {get_token('approver')}"}

    all_res = client.get("/api/v1/promotions", headers=headers)
    assert all_res.status_code == 200
    applied = [p for p in all_res.json() if p["status"] == "applied"]
    assert applied

    decision_id = applied[0]["decisionId"]
    by_decision = client.get(f"/api/v1/promotions?decisionId={decision_id}", headers=headers).json()
    assert by_decision and all(p["decisionId"] == decision_id for p in by_decision)

    rb = client.post(f"/api/v1/promotions/{by_decision[0]['id']}/rollback", headers=headers)
    assert rb.status_code == 200
    after = client.get(f"/api/v1/promotions?decisionId={decision_id}", headers=headers).json()
    assert any(p.get("rollbackOf") == by_decision[0]["id"] for p in after)
