"""The four fix actions, against a Kubernetes stand-in that uses the real client models.

The production applier (handoff step 1) will reuse ``apply_action``, so this is its safety net.
"""

from __future__ import annotations

import pytest

from tests.kube_fakes import NS, FakeCluster, fix, template, without_restart

from app.twin.kube import (  # isort: skip
    RESTARTED_AT,
    UnsupportedActionError,
    apply_action,
    previous_template,
    target_of,
)


@pytest.fixture
def cluster() -> FakeCluster:
    c = FakeCluster()
    c.config("svc-config", LOG_LEVEL="info", TIMEOUT="5s")
    c.deploy("svc", template("svc", "app:v1", "svc-config"))
    c.deploy("other")
    return c


def apply(c: FakeCluster, proposal) -> str:
    return apply_action(c, c, proposal, NS)


def dep(c: FakeCluster, name: str = "svc") -> dict:
    return c.deployments[(NS, name)]


# ── restart_pod ──


def test_restart_rolls_the_pods_and_changes_nothing_else(cluster):
    before = dep(cluster)["template"]
    assert apply(cluster, fix("restart_pod")) == "rollout restart deployment/svc"
    after = dep(cluster)["template"]
    assert RESTARTED_AT in after["metadata"]["annotations"]
    assert without_restart(after) == before
    assert dep(cluster)["generation"] == 2


# ── scale ──


@pytest.mark.parametrize(
    "payload,expected",
    [({"targetReplicas": 6}, 6), ({"replicas": 2}, 2), ({"targetReplicas": 0}, 0)],
)
def test_scale_sets_replicas(cluster, payload, expected):
    apply(cluster, fix("scale", **payload))
    assert dep(cluster)["replicas"] == expected
    assert cluster.writes == ["scale deployment/svc"]


def test_scale_accepts_a_numeric_string(cluster):
    apply(cluster, fix("scale", targetReplicas="4"))
    assert dep(cluster)["replicas"] == 4


@pytest.mark.parametrize("bad", ["lots", "", [3], -1])
def test_scale_refuses_a_bad_replica_count_without_touching_the_cluster(cluster, bad):
    with pytest.raises(UnsupportedActionError):
        apply(cluster, fix("scale", targetReplicas=bad))
    assert cluster.writes == []


# ── rollback_deployment ──


def test_rollback_to_a_named_image(cluster):
    change = apply(cluster, fix("rollback_deployment", image="app:v0"))
    assert change == "set image deployment/svc app=app:v0"
    assert cluster.image("svc") == "app:v0"


def test_rollback_to_a_named_image_only_changes_the_named_container(cluster):
    tpl = template("svc", "app:v2")
    tpl["spec"]["containers"].append({"name": "sidecar", "image": "proxy:v5"})
    cluster.release("svc", tpl)
    apply(cluster, fix("rollback_deployment", image="proxy:v4", container="sidecar"))
    images = [c["image"] for c in dep(cluster)["template"]["spec"]["containers"]]
    assert images == ["app:v2", "proxy:v4"]


def test_rollback_goes_to_the_previous_release_and_drops_stale_fields(cluster):
    good = dep(cluster)["template"]
    cluster.release("svc", template("svc", "app:v2", "svc-config", command=["sh", "-c", "exit 1"]))
    assert apply(cluster, fix("rollback_deployment")) == "rollout undo deployment/svc"
    # A merge patch would have left the bad command behind.
    assert dep(cluster)["template"] == good


def test_rollback_skips_revisions_that_only_restarted_the_bad_release(cluster):
    cluster.release("svc", template("svc", "app:broken"))
    apply(cluster, fix("restart_pod"))
    apply(cluster, fix("restart_pod"))
    apply(cluster, fix("rollback_deployment"))
    assert cluster.image("svc") == "app:v1"


def test_rollback_to_an_exact_revision(cluster):
    cluster.release("svc", template("svc", "app:v2"))
    cluster.release("svc", template("svc", "app:v3"))
    apply(cluster, fix("rollback_deployment", toRevision=1))
    assert cluster.image("svc") == "app:v1"


@pytest.mark.parametrize("payload", [{"toRevision": 99}, {}])
def test_rollback_with_nowhere_to_go_is_refused(cluster, payload):
    with pytest.raises(UnsupportedActionError):
        apply(cluster, fix("rollback_deployment", **payload))
    assert cluster.writes == []


def test_the_restored_template_has_no_replica_set_hash(cluster):
    cluster.release("svc", template("svc", "app:v2"))
    assert "pod-template-hash" not in previous_template(cluster, "svc", NS)["metadata"]["labels"]


# ── patch_config ──


def test_patch_config_changes_the_keys_and_restarts_the_pods(cluster):
    change = apply(cluster, fix("patch_config", configMap="svc-config", data={"TIMEOUT": 30}))
    assert change == "patch configmap/svc-config (TIMEOUT) and restart deployment/svc"
    assert cluster.data("svc-config") == {"LOG_LEVEL": "info", "TIMEOUT": "30"}
    assert dep(cluster)["env"]["TIMEOUT"] == "30", "the running pods must see the new value"


@pytest.mark.parametrize(
    "payload", [{}, {"configMap": "svc-config"}, {"configMap": "svc-config", "data": "TIMEOUT=1"}]
)
def test_patch_config_needs_a_config_map_and_data(cluster, payload):
    with pytest.raises(UnsupportedActionError):
        apply(cluster, fix("patch_config", **payload))
    assert cluster.writes == []


# ── all actions ──


def test_custom_scripts_are_never_replayed(cluster):
    with pytest.raises(UnsupportedActionError):
        apply(cluster, fix("custom_script", script="rm -rf /"))
    assert cluster.writes == []


@pytest.mark.parametrize(
    "action,payload",
    [
        ("restart_pod", {}),
        ("scale", {"targetReplicas": 5}),
        ("rollback_deployment", {"image": "app:v0"}),
        ("patch_config", {"configMap": "svc-config", "data": {"A": "1"}}),
    ],
)
def test_no_action_touches_another_deployment(cluster, action, payload):
    before = dict(dep(cluster, "other"))
    apply(cluster, fix(action, **payload))
    assert dep(cluster, "other") == before


def test_target_of():
    assert target_of(fix("restart_pod"), NS) == ("svc", NS)
    assert target_of(fix("restart_pod", namespace="edge"), NS) == ("svc", "edge")
    assert target_of(fix("restart_pod", None, service="svc"), NS) == ("svc", NS)
    with pytest.raises(UnsupportedActionError):
        target_of(fix("restart_pod", None), NS)
