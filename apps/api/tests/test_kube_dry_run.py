"""The real KubeDryRunner, end to end, against a small in-memory stand-in for two clusters.

The stand-in models the case that matters most: a bad release under a rolling update, where
the old pods stay ready next to a crash-looping new one.
"""

from __future__ import annotations

import asyncio
import copy
from types import SimpleNamespace

from app.models.dry_run import DryRunOutcome
from app.models.proposal import FixProposal
from app.twin.kube import KubeDryRunner, KubeSettings

GOOD = {
    "metadata": {"labels": {"app": "svc"}},
    "spec": {"containers": [{"name": "app", "image": "v1"}]},
}
BAD = {
    "metadata": {"labels": {"app": "svc"}},
    "spec": {"containers": [{"name": "app", "image": "v2-broken"}]},
}


Obj = SimpleNamespace


class ApiClient:
    def sanitize_for_serialization(self, obj):
        if isinstance(obj, SimpleNamespace):
            return {k: self.sanitize_for_serialization(v) for k, v in vars(obj).items()}
        return copy.deepcopy(obj)


class Cluster:
    """One deployment ("svc", 3 replicas) with its ReplicaSet history and derived pods."""

    def __init__(self, template):
        self.api_client = ApiClient()
        self.revisions = [copy.deepcopy(template)]
        self.template = copy.deepcopy(template)
        self.replicas = 3
        self.restarts = 0

    def _key(self, t):
        t = copy.deepcopy(t)
        t.get("metadata", {}).get("annotations", {}).pop("kubectl.kubernetes.io/restartedAt", None)
        return t

    def _set(self, template):
        self.template = copy.deepcopy(template)
        self.revisions.append(copy.deepcopy(template))

    def broken(self):
        return self.template["spec"]["containers"][0]["image"].endswith("broken")

    # AppsV1Api
    def read_namespaced_deployment(self, name, ns):
        healthy = not self.broken()
        return Obj(
            metadata=Obj(uid="dep-uid", generation=len(self.revisions), name=name),
            spec=Obj(
                replicas=self.replicas,
                selector=Obj(match_labels={"app": "svc"}),
                template=copy.deepcopy(self.template),
            ),
            status=Obj(
                observed_generation=len(self.revisions),
                updated_replicas=self.replicas if healthy else 1,
                ready_replicas=self.replicas,
                replicas=self.replicas if healthy else self.replicas + 1,
            ),
        )

    def replace_namespaced_deployment(self, name, ns, body):
        self.replicas = body["spec"]["replicas"]
        self._set(body["spec"]["template"])

    def patch_namespaced_deployment(self, name, ns, patch):
        t = copy.deepcopy(self.template)
        notes = patch["spec"]["template"]["metadata"]["annotations"]
        t.setdefault("metadata", {}).setdefault("annotations", {}).update(notes)
        self._set(t)

    def patch_namespaced_deployment_scale(self, name, ns, body):
        self.replicas = body["spec"]["replicas"]

    def list_namespaced_replica_set(self, ns, label_selector=""):
        return Obj(
            items=[
                Obj(
                    metadata=Obj(
                        annotations={"deployment.kubernetes.io/revision": str(i + 1)},
                        owner_references=[Obj(uid="dep-uid")],
                    ),
                    spec=Obj(template=copy.deepcopy(t)),
                )
                for i, t in enumerate(self.revisions)
            ]
        )

    # CoreV1Api
    def list_namespaced_config_map(self, ns):
        return Obj(items=[])

    def patch_namespaced_config_map(self, name, ns, body):
        pass

    def list_namespaced_pod(self, ns, label_selector=""):
        def pod(ready, reason=None, restarts=0):
            waiting = Obj(reason=reason) if reason else None
            c = Obj(
                ready=ready, restart_count=restarts, state=Obj(waiting=waiting), last_state=None
            )
            return Obj(
                metadata=Obj(deletion_timestamp=None),
                status=Obj(phase="Running", container_statuses=[c]),
            )

        pods = [pod(True) for _ in range(self.replicas)]
        if self.broken():
            self.restarts += 1
            pods.append(pod(False, "CrashLoopBackOff", self.restarts))
        return Obj(items=pods)


class Clients:
    def __init__(self, prod, twin):
        self.c = {"prod": prod, "twin": twin}

    def apps(self, name):
        return self.c[name]

    def core(self, name):
        return self.c[name]


def run(action, payload=None):
    prod, twin = Cluster(GOOD), Cluster(GOOD)
    prod._set(BAD)  # the bad release ships to production only
    s = KubeSettings(
        "prod",
        "twin",
        "p",
        "t",
        "production",
        settle_timeout_s=0.05,
        observe_window_s=0.02,
        poll_interval_s=0.01,
        reproduce_timeout_s=0.05,
    )
    runner = KubeDryRunner(s, Clients(prod, twin))
    p = FixProposal(
        id="p1",
        incidentId="i1",
        actionType=action,
        actionPayload={"deployment": "svc", **(payload or {})},
        createdAt="now",
    )
    result = asyncio.run(runner.run_dry_run(p, 0.9))
    return result, prod, twin


def test_rollback_of_a_bad_release_is_confirmed():
    result, prod, twin = run("rollback_deployment")
    assert result.outcome == DryRunOutcome.CONFIRMED_FIX, result
    assert result.health_delta["crashing_pods"] == -1
    assert not twin.broken()
    assert prod.broken(), "a dry-run must never touch production"


def test_restarting_a_bad_release_is_not_confirmed():
    result, _, twin = run("restart_pod")
    assert result.outcome in (DryRunOutcome.NO_EFFECT, DryRunOutcome.TIMED_OUT), result
    assert twin.broken()


def test_healthy_production_gives_inconclusive():
    prod, twin = Cluster(GOOD), Cluster(GOOD)
    s = KubeSettings(
        "prod",
        "twin",
        "p",
        "t",
        "production",
        settle_timeout_s=0.05,
        observe_window_s=0.02,
        poll_interval_s=0.01,
        reproduce_timeout_s=0.03,
    )
    p = FixProposal(
        id="p",
        incidentId="i",
        actionType="restart_pod",
        actionPayload={"deployment": "svc"},
        createdAt="now",
    )
    result = asyncio.run(KubeDryRunner(s, Clients(prod, twin)).run_dry_run(p, 0.9))
    assert result.outcome == DryRunOutcome.INCONCLUSIVE
