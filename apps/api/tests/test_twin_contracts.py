"""Twin contracts: outcome rules, the fake twin, TFS similarity and the cluster API."""

from __future__ import annotations

import asyncio

import pytest

from app.models.dry_run import DryRunOutcome
from app.models.proposal import FixProposal
from app.twin.contracts import HealthSnapshot
from app.twin.fake import FakeDryRunner, FakeFidelitySource
from app.twin.outcome import classify, health_delta
from app.twin.prometheus import cosine_similarity
from tests.utils import client, get_token

CRASHING = HealthSnapshot(desired_replicas=3, ready_replicas=1, restart_count=12)
HEALTHY = HealthSnapshot(desired_replicas=3, ready_replicas=3, restart_count=0)
DOWN = HealthSnapshot(desired_replicas=3, ready_replicas=0, restart_count=20)


@pytest.mark.parametrize(
    ("before", "before_r", "after", "after_r", "expected"),
    [
        (CRASHING, 2, HEALTHY, 0, DryRunOutcome.CONFIRMED_FIX),
        (CRASHING, 2, CRASHING, 2, DryRunOutcome.NO_EFFECT),
        (CRASHING, 2, DOWN, 3, DryRunOutcome.MADE_WORSE),
        # The twin never showed the problem, so it can't vouch for the fix.
        (HEALTHY, 0, HEALTHY, 0, DryRunOutcome.INCONCLUSIVE),
        (HEALTHY, 0, CRASHING, 2, DryRunOutcome.MADE_WORSE),
        # Every replica ready, but still restarting during the window: not fixed.
        (CRASHING, 2, HEALTHY, 1, DryRunOutcome.NO_EFFECT),
    ],
)
def test_classify(before, before_r, after, after_r, expected):
    assert classify(before, before_r, after, after_r) == expected


def test_error_rate_counts_when_present():
    noisy = HealthSnapshot(3, 3, 0, error_rate=0.30)
    clean = HealthSnapshot(3, 3, 0, error_rate=0.01)
    assert classify(noisy, 0, clean, 0) == DryRunOutcome.CONFIRMED_FIX
    assert classify(clean, 0, noisy, 0) == DryRunOutcome.MADE_WORSE
    assert health_delta(noisy, clean)["error_rate"] == pytest.approx(-0.29)


def test_cosine_similarity():
    a = {"svc=a": 10.0, "svc=b": 5.0}
    assert cosine_similarity(a, a) == pytest.approx(1.0)
    assert cosine_similarity(a, {"svc=a": 20.0, "svc=b": 10.0}) == pytest.approx(1.0)
    assert cosine_similarity(a, {"svc=c": 3.0}) == 0.0
    assert cosine_similarity(a, {}) == 0.0


def _proposal(twinnable: bool = True) -> FixProposal:
    return FixProposal(
        id="prop-test",
        incidentId="inc-test",
        actionType="scale",
        actionPayload={"deployment": "order-gateway", "targetReplicas": 4},
        twinnable=twinnable,
        createdAt="2026-01-01T00:00:00Z",
    )


def test_fake_dry_runner():
    runner = FakeDryRunner()
    ok = asyncio.run(runner.run_dry_run(_proposal(), 0.9))
    assert ok.outcome == DryRunOutcome.CONFIRMED_FIX and ok.tfs_at_decision == 0.9
    no = asyncio.run(runner.run_dry_run(_proposal(twinnable=False), 0.9))
    assert no.outcome == DryRunOutcome.INCONCLUSIVE


def test_fake_fidelity_in_range():
    s = asyncio.run(FakeFidelitySource().sample())
    assert 0 <= s.traffic_similarity <= 1 and 0 <= s.config_parity <= 1
    assert 0 <= s.twin_stability <= 1 and s.data_freshness_seconds >= 0


def test_cluster_api():
    h = {"Authorization": f"Bearer {get_token('viewer')}"}
    clusters = client.get("/api/v1/clusters", headers=h).json()
    assert {c["role"] for c in clusters} == {"prod", "twin"}
    twin = next(c for c in clusters if c["role"] == "twin")
    assert twin["twinOf"] == next(c["name"] for c in clusters if c["role"] == "prod")

    name = clusters[0]["name"]
    assert client.get(f"/api/v1/clusters/{name}/nodes", headers=h).status_code == 200
    deps = client.get(f"/api/v1/clusters/{name}/deployments?namespace=production", headers=h).json()
    assert deps and all(d["namespace"] == "production" for d in deps)
    pods = client.get(f"/api/v1/clusters/{name}/pods", headers=h).json()
    assert len(pods) == sum(
        d["replicas"] for d in client.get(f"/api/v1/clusters/{name}/deployments", headers=h).json()
    )
    assert client.get(f"/api/v1/clusters/{name}/events", headers=h).status_code == 200
    assert client.get("/api/v1/clusters/nope/nodes", headers=h).status_code == 404
    assert client.get("/api/v1/clusters").status_code in (401, 403)


def test_dry_run_endpoint_uses_twin():
    h = {"Authorization": f"Bearer {get_token('approver')}"}
    incidents = client.get("/api/v1/incidents", headers=h).json()["items"]
    for inc in incidents:
        props = client.get(f"/api/v1/incidents/{inc['id']}/proposals", headers=h).json()
        if props:
            res = client.post(f"/api/v1/proposals/{props[0]['id']}/dry-run?wait=true", headers=h)
            assert res.status_code == 200
            assert res.json()["outcome"] in {o.value for o in DryRunOutcome}
            return
    pytest.skip("seed has no proposals")


def test_prometheus_placeholders():
    from app.twin.prometheus import fill

    q = 'rate(x{namespace="$namespace",app="$deployment"}[1m])'
    assert fill(q, {"namespace": "production", "deployment": "api"}) == (
        'rate(x{namespace="production",app="api"}[1m])'
    )


def test_rollback_ignores_restart_only_revisions():
    from app.twin.kube import RESTARTED_AT, _template_key

    base = {"metadata": {"labels": {"app": "a"}}, "spec": {"containers": [{"image": "v1"}]}}
    restarted = {
        "metadata": {
            "labels": {"app": "a", "pod-template-hash": "abc"},
            "annotations": {RESTARTED_AT: "now"},
        },
        "spec": {"containers": [{"image": "v1"}]},
    }
    other = {"metadata": {"labels": {"app": "a"}}, "spec": {"containers": [{"image": "v2"}]}}
    assert _template_key(base) == _template_key(restarted)
    assert _template_key(base) != _template_key(other)


def test_kube_dry_run_reports_unreachable_twin():
    pytest.importorskip("kubernetes")
    from app.twin.kube import KubeClients, KubeDryRunner, KubeSettings

    s = KubeSettings("p", "t", "no-such-prod", "no-such-twin", "production")
    runner = KubeDryRunner(s, KubeClients({"p": "no-such-prod", "t": "no-such-twin"}))
    res = asyncio.run(runner.run_dry_run(_proposal(), 0.9))
    assert res.outcome == DryRunOutcome.TWIN_UNAVAILABLE


def test_stuck_rollout_counts_as_unhealthy():
    # 3 old pods still ready, 1 new pod from the bad release crash-looping.
    stuck = HealthSnapshot(desired_replicas=3, ready_replicas=3, restart_count=3, pod_count=4)
    rolled_back = HealthSnapshot(desired_replicas=3, ready_replicas=3, restart_count=0, pod_count=3)
    assert stuck.ready_ratio == 0.75
    assert classify(stuck, 0, rolled_back, 0) == DryRunOutcome.CONFIRMED_FIX
    assert classify(stuck, 0, stuck, 0) == DryRunOutcome.NO_EFFECT
