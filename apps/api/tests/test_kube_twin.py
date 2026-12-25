"""The real twin: dry-runs, health, fidelity inputs, resync and the cluster reader."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from tests.kube_fakes import (
    NS,
    FakeClients,
    FakeCluster,
    fix,
    items,
    kube_settings,
    node,
    pod,
    template,
)

from app.models.dry_run import DryRunOutcome  # isort: skip
from app.services.trust_scorer import compute_tfs
from app.twin.contracts import UnknownClusterError
from app.twin.kube import (
    SYNCED_AT,
    KubeClients,
    KubeClusterReader,
    KubeDryRunner,
    KubeFidelitySource,
    deployment_health,
    rollout_done,
)


def pair(breaks=None) -> tuple[FakeCluster, FakeCluster]:
    """Production and a twin that starts identical to it."""
    out = []
    for _ in range(2):
        c = FakeCluster(breaks) if breaks else FakeCluster()
        c.config("svc-config", TIMEOUT="5s", POOL="10")
        c.deploy("svc", template("svc", "app:v1", "svc-config"))
        out.append(c)
    return out[0], out[1]


def dry_run(prod, twin, proposal, prom=None, **settings):
    runner = KubeDryRunner(kube_settings(**settings), FakeClients(prod, twin), prom)
    return asyncio.run(runner.run_dry_run(proposal, 0.9))


class Prom:
    """Answers the queries with fixed numbers; ``error_rate`` may depend on the twin."""

    def __init__(self, vector=None, scalars=None):
        self._vector, self._scalars = vector or {}, scalars or {}

    async def vector(self, query):
        return self._vector

    async def scalar(self, query, fmt):
        v = self._scalars.get(query)
        return v() if callable(v) else v


# ── Dry-runs ──


def test_rollback_of_a_bad_release_is_confirmed_and_production_is_only_read():
    prod, twin = pair()
    prod.release("svc", template("svc", "app:broken"))
    r = dry_run(prod, twin, fix("rollback_deployment"))
    assert r.outcome == DryRunOutcome.CONFIRMED_FIX
    assert r.tfs_at_decision == 0.9 and r.proposal_id == "prop-t" and r.completed_at
    assert twin.image("svc") == "app:v1"
    assert prod.image("svc") == "app:broken" and prod.writes == []


def test_a_fix_that_ships_a_broken_image_is_not_confirmed():
    prod, twin = pair()
    prod.release("svc", template("svc", "app:broken"))
    r = dry_run(prod, twin, fix("rollback_deployment", image="app:also-broken"))
    assert r.outcome in (DryRunOutcome.NO_EFFECT, DryRunOutcome.TIMED_OUT)


def test_a_fix_that_breaks_a_healthy_service_made_it_worse():
    prod, twin = pair()
    r = dry_run(prod, twin, fix("rollback_deployment", image="app:broken"))
    assert r.outcome == DryRunOutcome.MADE_WORSE


def test_scaling_up_fixes_an_overloaded_service():
    prod, twin = pair()
    overloaded = Prom(
        scalars={"err": lambda: 0.4 if twin.deployments[(NS, "svc")]["replicas"] < 6 else 0.0}
    )
    r = dry_run(prod, twin, fix("scale", targetReplicas=6), prom=overloaded, error_rate_query="err")
    assert r.outcome == DryRunOutcome.CONFIRMED_FIX
    assert r.health_delta["error_rate"] == pytest.approx(-0.4)


def bad_timeout(tpl, env):
    return env.get("TIMEOUT") == "0s"


def test_patching_bad_config_is_confirmed():
    prod, twin = pair(bad_timeout)
    prod.config("svc-config", TIMEOUT="0s", POOL="10")
    prod.release("svc", template("svc", "app:v2", "svc-config"))
    r = dry_run(prod, twin, fix("patch_config", configMap="svc-config", data={"TIMEOUT": "5s"}))
    assert r.outcome == DryRunOutcome.CONFIRMED_FIX
    assert prod.data("svc-config")["TIMEOUT"] == "0s"


def test_an_earlier_dry_run_cannot_vouch_for_a_later_fix():
    """Production needs both keys changed. The first dry-run fixes one of them in the twin; if
    that leaks into the second dry-run, half a fix looks like a whole one and gets promoted."""

    def needs_both(tpl, env):
        return env.get("TIMEOUT") == "0s" or env.get("POOL") == "0"

    prod, twin = pair(needs_both)
    prod.config("svc-config", TIMEOUT="0s", POOL="0")
    prod.release("svc", template("svc", "app:v2", "svc-config"))
    asyncio.run(source(prod, twin).resync())
    first = dry_run(prod, twin, fix("patch_config", configMap="svc-config", data={"POOL": "10"}))
    second = dry_run(
        prod, twin, fix("patch_config", configMap="svc-config", data={"TIMEOUT": "5s"})
    )
    assert first.outcome != DryRunOutcome.CONFIRMED_FIX
    assert second.outcome != DryRunOutcome.CONFIRMED_FIX


def test_a_dry_run_only_syncs_the_config_its_deployment_uses():
    prod, twin = pair()
    prod.config("unrelated", A="1")
    dry_run(prod, twin, fix("restart_pod"))
    assert (NS, "unrelated") not in twin.config_maps


def test_a_twin_that_is_not_synced_keeps_its_own_state():
    prod, twin = pair()
    prod.release("svc", template("svc", "app:broken"))
    r = dry_run(prod, twin, fix("restart_pod"), sync_before_dry_run=False)
    assert r.outcome == DryRunOutcome.INCONCLUSIVE
    assert twin.image("svc") == "app:v1"


@pytest.mark.parametrize("which", ["prod", "twin"])
def test_an_unreachable_cluster_is_reported_not_raised(which):
    prod, twin = pair()
    (prod if which == "prod" else twin).down = True
    assert dry_run(prod, twin, fix("restart_pod")).outcome == DryRunOutcome.TWIN_UNAVAILABLE


def test_a_deployment_missing_from_the_twin_cannot_be_verified():
    prod, twin = pair()
    prod.deploy("new-svc")
    r = dry_run(prod, twin, fix("restart_pod", "new-svc"))
    assert r.outcome == DryRunOutcome.TWIN_UNAVAILABLE


@pytest.mark.parametrize(
    "proposal",
    [
        fix("custom_script", script="x"),
        fix("restart_pod", None),
        fix("scale"),
        fix("scale", targetReplicas="lots"),
        fix("restart_pod").model_copy(update={"twinnable": False}),
    ],
    ids=["custom-script", "no-deployment", "no-replicas", "bad-replicas", "not-twinnable"],
)
def test_a_proposal_the_twin_cannot_replay_is_inconclusive(proposal):
    prod, twin = pair()
    assert dry_run(prod, twin, proposal).outcome == DryRunOutcome.INCONCLUSIVE


def test_dry_runs_of_one_deployment_never_overlap():
    prod, twin = pair()
    prod.release("svc", template("svc", "app:broken"))
    runner = KubeDryRunner(kube_settings(), FakeClients(prod, twin))
    running, most = 0, 0
    observe = runner._observe

    async def counted(name, ns):
        nonlocal running, most
        running += 1
        most = max(most, running)
        try:
            return await observe(name, ns)
        finally:
            running -= 1

    runner._observe = counted

    async def both():
        await asyncio.gather(
            *(runner.run_dry_run(fix("rollback_deployment"), 0.9) for _ in range(2))
        )

    asyncio.run(both())
    assert most == 1


# ── Health ──


class OnePodList(FakeCluster):
    def __init__(self, pods):
        super().__init__()
        self.deploy("svc", replicas=2)
        self._list = pods

    def list_namespaced_pod(self, ns, label_selector=""):
        assert label_selector == "app=svc"
        return items("V1Pod", self._list)


@pytest.mark.parametrize(
    "extra,ready,crashing,count",
    [
        ([], 2, 0, 2),
        ([pod("c", "svc", waiting="CrashLoopBackOff", restarts=4)], 2, 1, 3),
        ([pod("c", "svc", waiting="ImagePullBackOff")], 2, 1, 3),
        ([pod("c", "svc", terminated="OOMKilled", restarts=1)], 2, 1, 3),
        ([pod("c", "svc", waiting="ContainerCreating")], 2, 0, 3),
        ([pod("c", "svc", started=False)], 2, 0, 3),
        # A pod on its way out is not counted against the new release.
        ([pod("c", "svc", waiting="CrashLoopBackOff", deleting=True)], 2, 0, 2),
    ],
    ids=["healthy", "crashloop", "bad-image", "oom", "starting", "unscheduled", "terminating"],
)
def test_health_counts_every_live_pod(extra, ready, crashing, count):
    c = OnePodList([pod("a", "svc"), pod("b", "svc"), *extra])
    h, _ = deployment_health(c, c, "svc", NS)
    assert (h.ready_replicas, h.crashing_pods, h.pod_count) == (ready, crashing, count)
    assert (h.ready_ratio == 1.0) is (not extra or count == 2)


def test_rollout_done_only_when_every_replica_is_new():
    c = FakeCluster()
    c.deploy("svc")
    assert rollout_done(c.read_namespaced_deployment("svc", NS))
    c.release("svc", template("svc", "app:broken"))
    assert not rollout_done(c.read_namespaced_deployment("svc", NS))


# ── Fidelity ──


def source(prod, twin, prod_prom=None, twin_prom=None, **s) -> KubeFidelitySource:
    return KubeFidelitySource(kube_settings(**s), FakeClients(prod, twin), prod_prom, twin_prom)


def sample(src):
    return asyncio.run(src.sample())


def test_an_identical_freshly_synced_twin_scores_full_marks():
    prod, twin = pair()
    mix = {"app=svc": 5.0}
    src = source(prod, twin, Prom(mix), Prom(mix), traffic_query="t")
    asyncio.run(src.resync())
    f = sample(src)
    assert (f.traffic_similarity, f.config_parity, f.twin_stability) == (1.0, 1.0, 1.0)
    assert f.data_freshness_seconds < 5 and f.source == "kube"


def test_a_blind_twin_scores_zero(policy_weights):
    """Nothing measurable: every input must count against trust."""
    prod, twin = pair()
    prod.down = twin.down = True
    f = sample(source(prod, twin))
    assert (f.traffic_similarity, f.config_parity, f.twin_stability) == (0.0, 0.0, 0.0)
    assert f.data_freshness_seconds == 3600.0
    assert "cluster" in f.notes and "traffic" in f.notes and "dataFreshness" in f.notes
    assert compute_tfs(0, 0, f.data_freshness_seconds, 0, policy_weights) == 0


@pytest.fixture
def policy_weights():
    from app.models.policy import PolicyWeights

    return PolicyWeights(traffic=0.3, configParity=0.3, dataFreshness=0.2, stability=0.2)


def test_no_production_traffic_is_not_similar():
    prod, twin = pair()
    f = sample(source(prod, twin, Prom({}), Prom({"app=svc": 1.0}), traffic_query="t"))
    assert f.traffic_similarity == 0.0


def test_config_parity_is_the_share_of_matching_deployments():
    prod, twin = pair()
    for c in (prod, twin):
        for n in ("b", "c", "d"):
            c.deploy(n)
    assert sample(source(prod, twin)).config_parity == 1.0
    twin.release("b", template("b", "app:v2"))
    assert sample(source(prod, twin)).config_parity == 0.75
    del twin.deployments[(NS, "c")]
    assert sample(source(prod, twin)).config_parity == 0.5


def test_config_parity_ignores_a_restart():
    prod, twin = pair()
    from app.twin.kube import apply_action

    apply_action(prod, prod, fix("restart_pod"), NS)
    assert sample(source(prod, twin)).config_parity == 1.0


@pytest.mark.parametrize("change", ["value", "missing-map", "other-map"])
def test_config_parity_sees_config_map_drift(change):
    """The architecture doc defines parity over ConfigMaps too, not only deployment specs."""
    prod, twin = pair()
    if change == "value":
        twin.config("svc-config", TIMEOUT="9s", POOL="10")
    elif change == "missing-map":
        del twin.config_maps[(NS, "svc-config")]
    else:
        twin.config("other", TIMEOUT="5s", POOL="10")
        twin.release("svc", template("svc", "app:v1", "other"))
    assert sample(source(prod, twin)).config_parity == 0.0


def test_data_lag_prefers_the_metric_then_the_last_resync():
    prod, twin = pair()
    lag = Prom(scalars={"lag": 42.04})
    assert sample(source(prod, twin, None, lag, data_lag_query="lag")).data_freshness_seconds == 42
    ago = (datetime.now(timezone.utc) - timedelta(seconds=600)).isoformat()
    twin.namespaces[NS]["metadata"]["annotations"] = {SYNCED_AT: ago}
    silent = Prom(scalars={"lag": None})
    f = sample(source(prod, twin, None, silent, data_lag_query="lag"))
    assert f.data_freshness_seconds == pytest.approx(600, abs=5)


def test_stability_drops_with_dead_nodes_and_churn():
    prod, twin = pair()
    src = source(prod, twin)
    assert sample(src).twin_stability == 1.0
    twin.system_restarts = [1, 0]  # one restart across two system pods
    assert sample(src).twin_stability == 0.5
    assert sample(src).twin_stability == 1.0, "only new restarts count"
    twin.nodes = [node("n1"), node("n2", ready=False)]
    assert sample(src).twin_stability == 0.5
    twin.nodes = []
    assert sample(src).twin_stability == 0.0


# ── Resync ──


def test_resync_makes_the_twin_match_production():
    prod, twin = pair()
    prod.config("svc-config", TIMEOUT="7s")  # POOL was removed in production
    prod.config("new-config", A="1")
    prod.config("kube-root-ca.crt", ca="prod-ca")
    prod.release("svc", template("svc", "app:v2", "svc-config"))
    prod.deploy("not-in-twin")
    twin.config("svc-config", TIMEOUT="5s", POOL="10", LEFT_BY_A_DRY_RUN="yes")
    asyncio.run(source(prod, twin).resync())
    assert twin.data("svc-config") == {"TIMEOUT": "7s"}, "keys gone from production must go"
    assert twin.data("new-config") == {"A": "1"}
    assert (NS, "kube-root-ca.crt") not in twin.config_maps
    assert twin.image("svc") == "app:v2"
    assert (NS, "not-in-twin") not in twin.deployments
    assert SYNCED_AT in twin.namespaces[NS]["metadata"]["annotations"]
    assert prod.writes == []


def test_a_failed_resync_is_not_recorded_as_fresh():
    prod, twin = pair()
    prod.down = True
    with pytest.raises(ConnectionError):
        asyncio.run(source(prod, twin).resync())
    assert not twin.namespaces[NS]["metadata"].get("annotations")


# ── Cluster reader ──


def test_cluster_reader():
    prod, twin = pair()
    prod.release("svc", template("svc", "app:broken"))
    prod.deployments[("edge", "gw")] = {**prod.deployments[(NS, "svc")], "uid": "uid-gw"}
    twin.down = True
    prod.events = [
        event("old", "2026-01-01T00:00:00Z"),
        event("new", "2026-01-02T00:00:00Z", ns="edge"),
    ]
    r = KubeClusterReader(kube_settings(), FakeClients(prod, twin))

    async def go():
        return (
            await r.list_clusters(),
            await r.list_nodes("prod"),
            await r.list_deployments("prod"),
            await r.list_deployments("prod", NS),
            await r.list_pods("prod", NS),
            await r.list_pods("prod"),
            await r.list_events("prod"),
            await r.list_events("prod", NS),
            await r.list_events("prod", limit=1),
        )

    clusters, nodes, all_deps, deps, pods, all_pods, events, ns_events, one = asyncio.run(go())
    assert [(c.name, c.role, c.reachable, c.twin_of) for c in clusters] == [
        ("prod", "prod", True, None),
        ("twin", "twin", False, "prod"),
    ]
    assert [(n.name, n.ready, n.roles) for n in nodes] == [
        ("n1", True, ["control-plane"]),
        ("n2", True, ["worker"]),
    ]
    assert len(all_deps) == 2 and [d.name for d in deps] == ["svc"]
    assert deps[0].image == "app:broken"
    assert [p.status for p in pods] == ["Running"] * 3 + ["CrashLoopBackOff"]
    assert all(p.deployment == "svc" and p.node == "n2" for p in pods)
    assert len(all_pods) == 8
    assert [e.reason for e in events] == ["new", "old"], "newest first"
    assert [e.reason for e in ns_events] == ["old"]
    assert [e.reason for e in one] == ["new"]
    assert events[0].object == "pod/svc-1"
    assert prod.writes == []


def event(reason: str, at: str, ns: str = NS) -> dict:
    return {
        "metadata": {"name": reason, "namespace": ns},
        "involvedObject": {"kind": "Pod", "name": "svc-1"},
        "reason": reason,
        "message": "m",
        "type": "Warning",
        "lastTimestamp": at,
    }


def test_unknown_clusters_are_refused_before_any_connection():
    with pytest.raises(UnknownClusterError):
        KubeClients({"prod": "ctx"}).core("nope")
