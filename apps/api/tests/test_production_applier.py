"""The applier that changes production: what it does, what it undoes, and what it refuses."""

from __future__ import annotations

import asyncio
import copy

import pytest

from tests.kube_fakes import NS, FakeClients, FakeCluster, fix, kube_settings, template

from app.models.dry_run import DryRunOutcome  # isort: skip
from kubernetes.client.exceptions import ApiException

from app.models.incident import Incident
from app.models.promotion import Promotion
from app.twin.applier import UNDO, KubeProductionApplier, NotAppliedError
from app.twin.kube import KubeDryRunner, UnsupportedActionError

CONFLICT = ApiException(status=409, reason="Conflict")
PROMOTION = Promotion(id="prom-1", decisionId="dec-1", appliedAt="now", status="applied")
ACTIONS = {
    "restart_pod": {},
    "scale": {"targetReplicas": 6},
    "rollback_deployment": {},
    "patch_config": {"configMap": "svc-config", "data": {"TIMEOUT": "30s", "NEW": "1"}},
}


def incident(cluster="prod"):
    return Incident(
        id="inc-t",
        createdAt="now",
        severity="P2",
        status="dry_running",
        service="svc",
        cluster=cluster,
        triggerSource="alert",
    )


@pytest.fixture
def clusters():
    """Production two releases in, on a bad one; and a twin that only ever ran the first."""
    prod, twin = FakeCluster(), FakeCluster()
    for c in (prod, twin):
        c.config("svc-config", TIMEOUT="5s", POOL="10")
        c.deploy("svc", template("svc", "app:v1", "svc-config"))
        c.deploy("other")
    prod.release("svc", template("svc", "app:v2", "svc-config"))
    prod.release("svc", template("svc", "app:broken", "svc-config"))
    return prod, twin


def applier(clusters):
    return KubeProductionApplier(kube_settings(), FakeClients(*clusters))


def apply(clusters, proposal, inc=None):
    asyncio.run(applier(clusters).apply(proposal, inc or incident()))


def rollback(clusters, proposal):
    # A new applier each time: the undo record must not live in the API's memory.
    asyncio.run(applier(clusters).rollback(PROMOTION, proposal, incident()))


def dry_run(clusters, proposal):
    runner = KubeDryRunner(kube_settings(), FakeClients(*clusters))
    return asyncio.run(runner.run_dry_run(proposal, 0.9)).outcome


def live(c, name="svc"):
    """Everything about a deployment that a fix may change."""
    d = c.deployments[(NS, name)]
    return copy.deepcopy((d["template"], d["replicas"], c.config_maps[(NS, "svc-config")]["data"]))


def undo_record(c):
    return c.deployments[(NS, "svc")]["annotations"].get(UNDO)


# ── The twin must test what production will get ──


def test_the_twin_rolls_back_to_productions_previous_release(clusters):
    """The twin never ran v2, so its own history would verify v1 while production got v2."""
    prod, twin = clusters
    assert dry_run(clusters, fix("rollback_deployment")) == DryRunOutcome.CONFIRMED_FIX
    apply(clusters, fix("rollback_deployment"))
    assert twin.image("svc") == prod.image("svc") == "app:v2"


def test_a_revision_number_means_productions_revision(clusters):
    prod, twin = clusters
    dry_run(clusters, fix("rollback_deployment", toRevision=2))
    apply(clusters, fix("rollback_deployment", toRevision=2))
    assert twin.image("svc") == prod.image("svc") == "app:v2"


# ── Apply and undo ──


@pytest.mark.parametrize("action", ACTIONS)
def test_each_fix_changes_production_and_can_be_undone_exactly(clusters, action):
    prod, twin = clusters
    before, twin_before, other = live(prod), live(twin), live(prod, "other")
    proposal = fix(action, **ACTIONS[action])
    apply(clusters, proposal)
    assert live(prod) != before
    assert undo_record(prod)
    rollback(clusters, proposal)
    assert live(prod) == before
    assert undo_record(prod) is None
    assert live(twin) == twin_before and live(prod, "other")[0] == other[0]


def test_the_undo_record_is_written_before_the_change(clusters):
    prod, _ = clusters
    apply(clusters, fix("scale", targetReplicas=6))
    assert prod.writes[:2] == ["annotate deployment/svc", "scale deployment/svc"]


def test_undoing_config_restarts_the_pods_with_the_old_values(clusters):
    prod, _ = clusters
    proposal = fix("patch_config", **ACTIONS["patch_config"])
    apply(clusters, proposal)
    assert prod.deployments[(NS, "svc")]["env"]["TIMEOUT"] == "30s"
    rollback(clusters, proposal)
    assert prod.deployments[(NS, "svc")]["env"] == {"TIMEOUT": "5s", "POOL": "10"}


def test_undoing_a_template_change_keeps_a_later_scale(clusters):
    prod, _ = clusters
    apply(clusters, fix("rollback_deployment"))
    prod.deployments[(NS, "svc")]["replicas"] = 9  # an autoscaler, since the fix
    rollback(clusters, fix("rollback_deployment"))
    assert prod.image("svc") == "app:broken"
    assert prod.deployments[(NS, "svc")]["replicas"] == 9


def test_a_busy_deployment_is_retried(clusters):
    """Kubernetes updates a crashing deployment's status constantly, which causes conflicts."""
    prod, _ = clusters
    prod.fail["replace deployment/svc"] = CONFLICT
    apply(clusters, fix("rollback_deployment"))
    assert prod.image("svc") == "app:v2"


# ── Failing halfway ──


@pytest.mark.parametrize(
    "action,breaks",
    [
        ("patch_config", "patch deployment/svc"),  # config already changed, restart fails
        ("rollback_deployment", "replace deployment/svc"),
        ("scale", "scale deployment/svc"),
    ],
)
def test_a_fix_that_fails_halfway_leaves_production_as_it_was(clusters, action, breaks):
    prod, _ = clusters
    before = live(prod)
    prod.fail[breaks] = ApiException(status=500, reason="boom")
    with pytest.raises(ApiException):
        apply(clusters, fix(action, **ACTIONS[action]))
    assert live(prod) == before
    assert undo_record(prod) is None


def test_a_failed_fix_keeps_the_previous_fixs_undo_record(clusters):
    prod, _ = clusters
    apply(clusters, fix("rollback_deployment"))
    kept = undo_record(prod)
    prod.fail["scale"] = ApiException(status=500)
    second = fix("scale", targetReplicas=6).model_copy(update={"id": "prop-2"})
    with pytest.raises(ApiException):
        apply(clusters, second)
    assert undo_record(prod) == kept


def test_it_says_so_when_it_cannot_clean_up(clusters):
    prod, _ = clusters
    prod.fail["patch deployment/svc"] = ApiException(status=500)
    prod.fail["replace deployment/svc"] = ApiException(status=500)
    with pytest.raises(NotAppliedError, match="may be partly changed"):
        apply(clusters, fix("patch_config", **ACTIONS["patch_config"]))


def test_a_half_finished_rollback_can_be_run_again(clusters):
    prod, _ = clusters
    before = live(prod)
    proposal = fix("patch_config", **ACTIONS["patch_config"])
    apply(clusters, proposal)
    prod.fail["replace deployment/svc"] = ApiException(status=500)
    with pytest.raises(ApiException):
        rollback(clusters, proposal)
    rollback(clusters, proposal)
    assert live(prod) == before


# ── Refusals: production is not written to at all ──


@pytest.mark.parametrize(
    "proposal,inc",
    [
        (fix("restart_pod", namespace="kube-system"), incident()),
        (fix("restart_pod"), incident("prod-us-1")),
        (fix("restart_pod", None, service="svc"), incident()),
    ],
    ids=["other-namespace", "other-cluster", "no-deployment"],
)
def test_it_only_touches_what_it_manages(clusters, proposal, inc):
    with pytest.raises(NotAppliedError):
        apply(clusters, proposal, inc)
    assert clusters[0].writes == []


def test_custom_scripts_are_never_run(clusters):
    before = live(clusters[0])
    with pytest.raises(UnsupportedActionError):
        apply(clusters, fix("custom_script", script="rm -rf /"))
    assert live(clusters[0]) == before


@pytest.mark.parametrize("change", ["release", "config", "history"])
def test_a_fix_verified_against_an_older_production_is_refused(clusters, change):
    prod, _ = clusters
    dry_run(clusters, fix("rollback_deployment"))
    broken = template("svc", "app:broken", "svc-config")
    if change == "release":
        prod.release("svc", template("svc", "app:v4", "svc-config"))
    elif change == "config":
        prod.config("svc-config", TIMEOUT="9s")
    else:  # same release again, but "the previous one" is now a different release
        prod.release("svc", template("svc", "app:v4", "svc-config"))
        prod.release("svc", broken)
    with pytest.raises(NotAppliedError, match="changed since the dry-run"):
        apply(clusters, fix("rollback_deployment"))
    assert prod.writes == []


def test_a_restart_or_autoscaling_does_not_void_a_dry_run(clusters):
    prod, _ = clusters
    dry_run(clusters, fix("rollback_deployment"))
    again = copy.deepcopy(prod.deployments[(NS, "svc")]["template"])
    again["metadata"]["annotations"] = {"kubectl.kubernetes.io/restartedAt": "now"}
    prod.release("svc", again)
    prod.deployments[(NS, "svc")]["replicas"] = 5
    apply(clusters, fix("rollback_deployment"))
    assert prod.image("svc") == "app:v2"


def test_a_human_can_approve_while_the_twin_is_down(clusters):
    prod, twin = clusters
    twin.down = True
    apply(clusters, fix("rollback_deployment"))
    assert prod.image("svc") == "app:v2"


def test_rollback_never_overwrites_a_newer_release(clusters):
    prod, _ = clusters
    apply(clusters, fix("rollback_deployment"))
    prod.release("svc", template("svc", "app:v9", "svc-config"))
    with pytest.raises(NotAppliedError, match="changed since"):
        rollback(clusters, fix("rollback_deployment"))
    assert prod.image("svc") == "app:v9"


def test_rollback_never_overwrites_newer_config(clusters):
    prod, _ = clusters
    proposal = fix("patch_config", **ACTIONS["patch_config"])
    apply(clusters, proposal)
    prod.data("svc-config")["TIMEOUT"] = "60s"
    with pytest.raises(NotAppliedError, match="changed since"):
        rollback(clusters, proposal)
    assert prod.data("svc-config")["TIMEOUT"] == "60s"


def test_only_the_latest_fix_can_be_undone(clusters):
    apply(clusters, fix("rollback_deployment"))
    apply(clusters, fix("scale", targetReplicas=6).model_copy(update={"id": "prop-2"}))
    with pytest.raises(NotAppliedError, match="no undo record"):
        rollback(clusters, fix("rollback_deployment"))
