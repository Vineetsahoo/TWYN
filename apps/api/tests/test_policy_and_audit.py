"""Policy changes and the audit log."""

from __future__ import annotations

from tests.utils import client, get_token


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
