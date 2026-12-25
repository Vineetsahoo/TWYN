"""Metrics: measured from real incidents, plus the benchmark harness's results file."""

from __future__ import annotations

import json

from tests.utils import auth, client


def _get(name: str) -> dict:
    r = client.get(f"/api/v1/metrics/{name}", headers=auth("viewer"))
    assert r.status_code == 200
    return r.json()


def test_metrics_without_benchmark_results(monkeypatch, tmp_path):
    monkeypatch.setenv("TWYN_BENCHMARK_RESULTS", str(tmp_path / "missing.json"))
    mttr = _get("mttr")
    # The seed has fixes promoted by the gate and by a person: both are measured
    assert mttr["twynGateSamples"] > 0 and mttr["approvalGateSamples"] > 0
    assert mttr["twynGateMinutes"] > 0 and mttr["noGateMinutes"] is None
    assert mttr["source"] == "live"
    attack = _get("attack-catch-rate")
    assert attack["mode"] == "not_measured" and attack["catchRatePercentage"] is None
    assert "ratePercentage" in _get("bad-promotion-rate")
    assert "interruptionRatePercentage" in _get("human-interruption-rate")


def test_metrics_read_benchmark_results(monkeypatch, tmp_path):
    f = tmp_path / "latest.json"
    f.write_text(
        json.dumps(
            {
                "generatedAt": "2027-01-10T12:00:00Z",
                "attacks": {"total": 50, "caughtByTwynGate": 48},
                "mttrMinutes": {"noGate": 14.2, "approvalGate": 40, "twynGate": 7},
            }
        )
    )
    monkeypatch.setenv("TWYN_BENCHMARK_RESULTS", str(f))
    attack = _get("attack-catch-rate")
    assert attack == {
        "totalAttacksSimulated": 50,
        "caughtByTwin": 48,
        "catchRatePercentage": 96.0,
        "mode": "evaluation_harness",
        "generatedAt": "2027-01-10T12:00:00Z",
    }
    mttr = _get("mttr")
    assert mttr["noGateMinutes"] == 14.2 and mttr["source"] == "live+benchmark"


def test_unreadable_results_are_ignored(monkeypatch, tmp_path):
    f = tmp_path / "latest.json"
    f.write_text("{not json")
    monkeypatch.setenv("TWYN_BENCHMARK_RESULTS", str(f))
    assert _get("attack-catch-rate")["mode"] == "not_measured"
