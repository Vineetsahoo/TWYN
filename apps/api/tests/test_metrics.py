"""Metrics endpoints."""

from __future__ import annotations

from tests.utils import client, get_token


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
