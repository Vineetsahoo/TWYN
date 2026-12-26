"""Real twin backed by Kubernetes (``TWYN_TWIN_BACKEND=kube``).

Talks to two clusters through kubeconfig contexts: production (only read by the code in this
module; ``app.twin.applier`` is what changes it) and the twin
(where dry-runs change things). Locally these are the two kind clusters that
``infra/kind/up.sh`` creates.

The ``kubernetes`` client is synchronous, so every call runs in a worker thread.
"""

from __future__ import annotations

import asyncio
import dataclasses
import hashlib
import json
import logging
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

from app.models.cluster import ClusterEvent, ClusterInfo, DeploymentInfo, NodeInfo, PodInfo
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.proposal import ActionType, FixProposal
from app.twin import outcome as rules
from app.twin.contracts import FidelityInputs, HealthSnapshot, UnknownClusterError
from app.twin.prometheus import PrometheusClient, cosine_similarity

logger = logging.getLogger(__name__)

RESTARTED_AT = "kubectl.kubernetes.io/restartedAt"
REVISION = "deployment.kubernetes.io/revision"


class UnsupportedActionError(ValueError):
    """The proposal cannot be replayed in the twin (for example a custom script)."""


@dataclass(frozen=True)
class KubeSettings:
    prod_cluster: str
    twin_cluster: str
    prod_context: str
    twin_context: str
    namespace: str  # default namespace of the workloads Twyn manages
    settle_timeout_s: float = 180.0
    observe_window_s: float = 30.0
    poll_interval_s: float = 3.0
    sync_before_dry_run: bool = True
    reproduce_timeout_s: float = 60.0
    prod_prometheus_url: Optional[str] = None
    twin_prometheus_url: Optional[str] = None
    error_rate_query: Optional[str] = None  # may use $deployment and $namespace
    latency_p99_query: Optional[str] = None
    traffic_query: Optional[str] = None  # must return one series per service
    data_lag_query: Optional[str] = None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class KubeClients:
    """Lazily built API clients, one set per kubeconfig context."""

    def __init__(self, contexts: dict[str, str]) -> None:
        self._contexts = contexts  # cluster name -> context
        self._cache: dict[str, Any] = {}

    def names(self) -> list[str]:
        return list(self._contexts)

    def _api_client(self, cluster: str) -> Any:
        if cluster not in self._contexts:
            raise UnknownClusterError(cluster)
        if cluster not in self._cache:
            from kubernetes import config  # optional dependency: pip install -e ".[twin]"

            try:
                self._cache[cluster] = config.new_client_from_config(
                    context=self._contexts[cluster]
                )
            except config.ConfigException:
                # Running inside a cluster with a service account instead of a kubeconfig.
                from kubernetes import client

                config.load_incluster_config()
                self._cache[cluster] = client.ApiClient()
        return self._cache[cluster]

    def core(self, cluster: str) -> Any:
        from kubernetes import client

        return client.CoreV1Api(self._api_client(cluster))

    def apps(self, cluster: str) -> Any:
        from kubernetes import client

        return client.AppsV1Api(self._api_client(cluster))


# ── Health measurement ──────────────────────────────────────────────────────────────────


def _selector(dep: Any) -> str:
    labels = dep.spec.selector.match_labels or {}
    return ",".join(f"{k}={v}" for k, v in sorted(labels.items()))


CRASH_REASONS = {
    "CrashLoopBackOff",
    "Error",
    "OOMKilled",
    "ImagePullBackOff",
    "ErrImagePull",
    "CreateContainerConfigError",
    "CreateContainerError",
    "RunContainerError",
    "InvalidImageName",
}


def _pod_status(pod: Any) -> tuple[str, bool, int]:
    """(status text like kubectl shows, ready, restart count)."""
    statuses = pod.status.container_statuses or []
    restarts = sum(c.restart_count or 0 for c in statuses)
    ready = bool(statuses) and all(c.ready for c in statuses)
    text = pod.status.phase or "Unknown"
    if pod.metadata.deletion_timestamp:
        text = "Terminating"
    for c in statuses:
        if c.state and c.state.waiting and c.state.waiting.reason:
            text = c.state.waiting.reason
            break
        if c.last_state and c.last_state.terminated and not c.ready:
            text = c.last_state.terminated.reason or text
    return text, ready, restarts


def deployment_health(
    apps: Any, core: Any, name: str, namespace: str
) -> tuple[HealthSnapshot, Any]:
    dep = apps.read_namespaced_deployment(name, namespace)
    pods = core.list_namespaced_pod(namespace, label_selector=_selector(dep)).items
    live = [p for p in pods if not p.metadata.deletion_timestamp]
    ready = sum(1 for p in live if _pod_status(p)[1])
    restarts = sum(_pod_status(p)[2] for p in live)
    crashing = sum(1 for p in live if not _pod_status(p)[1] and _pod_status(p)[0] in CRASH_REASONS)
    desired = dep.spec.replicas if dep.spec.replicas is not None else 1
    snap = HealthSnapshot(
        desired_replicas=desired,
        ready_replicas=ready,
        restart_count=restarts,
        pod_count=len(live),
        crashing_pods=crashing,
    )
    return snap, dep


async def measure(
    clients: KubeClients,
    s: KubeSettings,
    cluster: str,
    prom: Optional[PrometheusClient],
    name: str,
    ns: str,
) -> tuple[HealthSnapshot, Any]:
    """A deployment's health in one cluster, with that cluster's Prometheus when it has one."""
    h, dep = await asyncio.to_thread(
        deployment_health, clients.apps(cluster), clients.core(cluster), name, ns
    )
    if prom:
        fmt = {"deployment": name, "namespace": ns}
        err = await prom.scalar(s.error_rate_query, fmt)
        lat = await prom.scalar(s.latency_p99_query, fmt)
        h = dataclasses.replace(h, error_rate=err, latency_p99_ms=lat)
    return h, dep


def rollout_done(dep: Any) -> bool:
    s, desired = dep.status, dep.spec.replicas if dep.spec.replicas is not None else 1
    return (
        (s.observed_generation or 0) >= (dep.metadata.generation or 0)
        and (s.updated_replicas or 0) == desired
        and (s.ready_replicas or 0) == desired
        and (s.replicas or 0) == desired
    )


# ── Fix actions (the twin and production run the same ones) ────────────────────────────


def target_of(proposal: FixProposal, default_namespace: str) -> tuple[str, str]:
    p = proposal.action_payload
    name = p.get("deployment") or p.get("service")
    if not name:
        raise UnsupportedActionError("actionPayload needs a 'deployment'")
    return str(name), str(p.get("namespace") or default_namespace)


def _restart_patch() -> dict[str, Any]:
    return {"spec": {"template": {"metadata": {"annotations": {RESTARTED_AT: _now()}}}}}


def apply_action(
    apps: Any, core: Any, proposal: FixProposal, default_namespace: str, history: Any = None
) -> str:
    """Apply one of the four fix actions. Returns a one-line description of what changed.

    ``history`` is the cluster whose releases a rollback chooses from, if not the changed one:
    the twin has its own history, but must test the release production will go back to.
    """
    name, ns = target_of(proposal, default_namespace)
    p = proposal.action_payload
    kind = proposal.action_type

    if kind == ActionType.RESTART_POD:
        apps.patch_namespaced_deployment(name, ns, _restart_patch())
        return f"rollout restart deployment/{name}"

    if kind == ActionType.SCALE:
        replicas = p.get("targetReplicas", p.get("replicas"))
        if replicas is None:
            raise UnsupportedActionError("scale needs 'targetReplicas'")
        try:
            count = int(replicas)
        except (TypeError, ValueError):
            count = -1
        if count < 0:
            raise UnsupportedActionError(f"targetReplicas must be 0 or more, not {replicas!r}")
        apps.patch_namespaced_deployment_scale(name, ns, {"spec": {"replicas": count}})
        return f"scale deployment/{name} --replicas={count}"

    if kind == ActionType.ROLLBACK_DEPLOYMENT:
        if p.get("image"):
            dep = apps.read_namespaced_deployment(name, ns)
            container = p.get("container") or dep.spec.template.spec.containers[0].name
            patch = {
                "spec": {
                    "template": {"spec": {"containers": [{"name": container, "image": p["image"]}]}}
                }
            }
            apps.patch_namespaced_deployment(name, ns, patch)
            return f"set image deployment/{name} {container}={p['image']}"
        template = previous_template(history or apps, name, ns, p.get("toRevision"))
        replace_template(apps, name, ns, template)
        return f"rollout undo deployment/{name}"

    if kind == ActionType.PATCH_CONFIG:
        cm, data = p.get("configMap"), p.get("data")
        if not cm or not isinstance(data, dict):
            raise UnsupportedActionError("patch_config needs 'configMap' and a 'data' object")
        core.patch_namespaced_config_map(cm, ns, {"data": {k: str(v) for k, v in data.items()}})
        # Pods read config at start, so restart them to pick it up.
        apps.patch_namespaced_deployment(name, ns, _restart_patch())
        return f"patch configmap/{cm} ({', '.join(sorted(data))}) and restart deployment/{name}"

    raise UnsupportedActionError(f"Twyn cannot run a {kind.value}")


def previous_template(apps: Any, name: str, ns: str, to_revision: Any = None) -> dict[str, Any]:
    """The pod template of an earlier ReplicaSet, like ``kubectl rollout undo``."""
    dep = apps.read_namespaced_deployment(name, ns)
    rs_list = apps.list_namespaced_replica_set(ns, label_selector=_selector(dep)).items
    owned = [
        rs
        for rs in rs_list
        if any(o.uid == dep.metadata.uid for o in (rs.metadata.owner_references or []))
    ]
    by_rev = sorted(owned, key=lambda rs: int((rs.metadata.annotations or {}).get(REVISION, 0)))
    if to_revision is not None:
        match = [
            rs for rs in by_rev if (rs.metadata.annotations or {}).get(REVISION) == str(to_revision)
        ]
        if not match:
            raise UnsupportedActionError(f"revision {to_revision} not found")
        rs = match[0]
    else:
        # The newest revision that actually runs something different. Restarts only add an
        # annotation, so plain "previous revision" can land on the same broken release.
        current = template_key(apps.api_client.sanitize_for_serialization(dep.spec.template))
        older = [
            rs
            for rs in reversed(by_rev)
            if template_key(apps.api_client.sanitize_for_serialization(rs.spec.template)) != current
        ]
        if not older:
            raise UnsupportedActionError("no earlier, different revision to roll back to")
        rs = older[0]
    template = apps.api_client.sanitize_for_serialization(rs.spec.template)
    template.get("metadata", {}).get("labels", {}).pop("pod-template-hash", None)
    return template


def template_key(template: dict[str, Any]) -> Any:
    """A pod template without the fields that change on every restart or ReplicaSet."""
    meta = template.get("metadata", {}) or {}
    labels = {k: v for k, v in (meta.get("labels") or {}).items() if k != "pod-template-hash"}
    notes = {k: v for k, v in (meta.get("annotations") or {}).items() if k != RESTARTED_AT}
    return (labels, notes, template.get("spec"))


def replace_template(
    apps: Any, name: str, ns: str, template: dict[str, Any], replicas: Any = None
) -> None:
    """Swap a deployment's whole pod template (a patch would merge, leaving stale fields)."""
    for attempt in range(5):
        dep = apps.read_namespaced_deployment(name, ns)
        body = apps.api_client.sanitize_for_serialization(dep)
        body["spec"]["template"] = template
        if replicas is not None:
            body["spec"]["replicas"] = replicas
        body.pop("status", None)
        try:
            apps.replace_namespaced_deployment(name, ns, body)
            return
        except Exception as e:
            # 409: changed since it was read. A crashing deployment's status changes all the time.
            if getattr(e, "status", None) != 409 or attempt == 4:
                raise


def sync_from_prod(prod_apps: Any, twin_apps: Any, name: str, ns: str) -> None:
    """Copy production's pod template and replica count to the twin, so it shows the incident."""
    prod = prod_apps.read_namespaced_deployment(name, ns)
    template = prod_apps.api_client.sanitize_for_serialization(prod.spec.template)
    replace_template(twin_apps, name, ns, template, prod.spec.replicas)


def config_map_names(node: Any) -> set[str]:
    """Every ConfigMap a serialised pod spec refers to (envFrom, env and volumes)."""
    if isinstance(node, list):
        return set().union(*(config_map_names(x) for x in node))
    if not isinstance(node, dict):
        return set()
    names = {
        ref["name"]
        for k in ("configMapRef", "configMapKeyRef", "configMap")
        if isinstance(ref := node.get(k), dict) and ref.get("name")
    }
    return names.union(*(config_map_names(v) for v in node.values()))


def _copy_config_map(twin_core: Any, cm: Any, ns: str) -> None:
    """Make one twin ConfigMap equal to production's. A patch would leave extra keys behind."""
    body = {
        "metadata": {"name": cm.metadata.name},
        "data": cm.data or {},
        "binaryData": cm.binary_data or {},
    }
    try:
        twin_core.replace_namespaced_config_map(cm.metadata.name, ns, body)
    except Exception as e:
        if getattr(e, "status", None) != 404:
            raise
        twin_core.create_namespaced_config_map(ns, body)


def sync_config_of(prod_apps: Any, prod_core: Any, twin_core: Any, name: str, ns: str) -> None:
    """Copy the ConfigMaps a deployment uses, so an earlier dry-run's edits can't leak into this
    one and make half a fix look like a whole one."""
    prod = prod_apps.read_namespaced_deployment(name, ns)
    template = prod_apps.api_client.sanitize_for_serialization(prod.spec.template)
    for cm_name in sorted(config_map_names(template)):
        try:
            cm = prod_core.read_namespaced_config_map(cm_name, ns)
        except Exception as e:
            if getattr(e, "status", None) != 404:
                raise
            continue  # production doesn't have it either
        _copy_config_map(twin_core, cm, ns)


def digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def state_of(apps: Any, core: Any, proposal: FixProposal, default_namespace: str) -> str:
    """A fingerprint of everything in a cluster that decides what this fix will do there: the pod
    template, the ConfigMaps and, for a rollback, the release it goes back to. Restarts and the
    replica count are left out, or an autoscaler would void every dry-run."""
    name, ns = target_of(proposal, default_namespace)
    p = proposal.action_payload
    dep = apps.read_namespaced_deployment(name, ns)
    template = apps.api_client.sanitize_for_serialization(dep.spec.template)
    used = config_map_names(template) | ({p["configMap"]} if p.get("configMap") else set())
    config = {
        cm.metadata.name: [cm.data or {}, cm.binary_data or {}]
        for cm in core.list_namespaced_config_map(ns).items
        if cm.metadata.name in used
    }
    state = [template_key(template), config]
    if proposal.action_type == ActionType.ROLLBACK_DEPLOYMENT and not p.get("image"):
        state.append(template_key(previous_template(apps, name, ns, p.get("toRevision"))))
    return digest(state)


# In the twin: proposal id -> state_of(production) its dry-run started from.
VERIFIED = "twyn-dry-runs"


def record_verified_state(twin_core: Any, proposal_id: str, ns: str, state: str) -> None:
    try:
        twin_core.patch_namespaced_config_map(VERIFIED, ns, {"data": {proposal_id: state}})
    except Exception as e:
        if getattr(e, "status", None) != 404:
            raise
        body = {"metadata": {"name": VERIFIED}, "data": {proposal_id: state}}
        twin_core.create_namespaced_config_map(ns, body)


def verified_state(twin_core: Any, proposal_id: str, ns: str) -> Optional[str]:
    try:
        return (twin_core.read_namespaced_config_map(VERIFIED, ns).data or {}).get(proposal_id)
    except Exception as e:
        if getattr(e, "status", None) == 404:
            return None
        raise


SYNCED_AT = "twyn.dev/synced-at"


def resync_namespace(
    prod_apps: Any, prod_core: Any, twin_apps: Any, twin_core: Any, ns: str
) -> int:
    """Make the twin's workloads match production: ConfigMaps first, then deployments.

    Deployments missing from the twin are skipped (creating them is the deploy pipeline's
    job). Records the time on the twin namespace, which is the data-freshness fallback.
    """
    for cm in prod_core.list_namespaced_config_map(ns).items:
        if cm.metadata.name == "kube-root-ca.crt":
            continue
        _copy_config_map(twin_core, cm, ns)
    twin_names = {d.metadata.name for d in twin_apps.list_namespaced_deployment(ns).items}
    synced = 0
    for d in prod_apps.list_namespaced_deployment(ns).items:
        if d.metadata.name in twin_names:
            sync_from_prod(prod_apps, twin_apps, d.metadata.name, ns)
            synced += 1
    twin_core.patch_namespace(ns, {"metadata": {"annotations": {SYNCED_AT: _now()}}})
    return synced


def comparable_template(api_client: Any, dep: Any, config_maps: dict[str, Any]) -> Any:
    """The parts of a deployment that should match between prod and twin, with the contents of
    the ConfigMaps it uses (``config_maps`` is name -> contents)."""
    spec = api_client.sanitize_for_serialization(dep.spec.template.spec)
    containers = [
        {k: c.get(k) for k in ("name", "image", "command", "args", "env", "envFrom", "resources")}
        for c in spec.get("containers", [])
    ]
    return containers, {n: config_maps.get(n) for n in config_map_names(spec)}


# ── DryRunner ───────────────────────────────────────────────────────────────────────────


class KubeDryRunner:
    def __init__(
        self, s: KubeSettings, clients: KubeClients, prom: Optional[PrometheusClient] = None
    ) -> None:
        self.s, self.k, self.prom = s, clients, prom
        self._sleep = asyncio.sleep
        self._locks: dict[tuple[str, str], asyncio.Lock] = {}

    async def _measure(self, name: str, ns: str) -> HealthSnapshot:
        h, _ = await measure(self.k, self.s, self.s.twin_cluster, self.prom, name, ns)
        return h

    async def _observe(self, name: str, ns: str) -> tuple[HealthSnapshot, int]:
        """Sample health through the whole window and keep the worst sample.

        One look at the end can miss a pod that crashes and recovers in between, so a fix is
        only called healthy if every sample was.
        """
        samples = [await self._measure(name, ns)]
        deadline = time.monotonic() + self.s.observe_window_s
        while time.monotonic() < deadline:
            await self._sleep(min(self.s.poll_interval_s, max(0.0, deadline - time.monotonic())))
            samples.append(await self._measure(name, ns))
        restarts = max(0, samples[-1].restart_count - samples[0].restart_count)
        return rules.worst(samples), restarts

    async def _wait_for_incident(self, name: str, ns: str) -> None:
        """Give the twin time to show the incident after syncing from production.

        Crash loops and leaks take a while to surface. Returns early once the deployment looks
        unhealthy, or after the timeout (then the before-observation decides).
        """
        deadline = time.monotonic() + self.s.reproduce_timeout_s
        while time.monotonic() < deadline:
            if not rules.is_healthy(await self._measure(name, ns), 0):
                return
            await self._sleep(self.s.poll_interval_s)

    async def _wait_rollout(self, name: str, ns: str, timeout: Optional[float] = None) -> bool:
        apps = self.k.apps(self.s.twin_cluster)
        deadline = time.monotonic() + (self.s.settle_timeout_s if timeout is None else timeout)
        while time.monotonic() < deadline:
            dep = await asyncio.to_thread(apps.read_namespaced_deployment, name, ns)
            if rollout_done(dep):
                return True
            await self._sleep(self.s.poll_interval_s)
        return False

    async def run_dry_run(self, proposal: FixProposal, current_tfs: float) -> DryRunResult:
        started = _now()

        def result(
            outcome: DryRunOutcome, delta: Optional[dict[str, float]] = None, **notes: Any
        ) -> DryRunResult:
            if notes:
                logger.info("dry-run %s: %s %s", proposal.id, outcome.value, notes)
            return DryRunResult(
                id=f"dr-{uuid.uuid4().hex[:6]}",
                proposalId=proposal.id,
                startedAt=started,
                completedAt=_now(),
                outcome=outcome,
                healthDelta=delta or {},
                tfsAtDecision=current_tfs,
            )

        if not proposal.twinnable or proposal.action_type == ActionType.CUSTOM_SCRIPT:
            return result(DryRunOutcome.INCONCLUSIVE, reason="not twinnable")
        try:
            name, ns = target_of(proposal, self.s.namespace)
        except UnsupportedActionError as e:
            return result(DryRunOutcome.INCONCLUSIVE, reason=str(e))

        # One dry-run per deployment at a time, or two runs would measure each other's changes.
        lock = self._locks.setdefault((name, ns), asyncio.Lock())
        async with lock:
            try:
                apps, core = self.k.apps(self.s.twin_cluster), self.k.core(self.s.twin_cluster)
                prod_apps = self.k.apps(self.s.prod_cluster)
                prod_core = self.k.core(self.s.prod_cluster)
                # So the applier can tell if production changes between now and the promotion.
                state = await asyncio.to_thread(
                    state_of, prod_apps, prod_core, proposal, self.s.namespace
                )
                await asyncio.to_thread(record_verified_state, core, proposal.id, ns, state)
                if self.s.sync_before_dry_run:
                    # Config first: pods read it when the synced template starts them.
                    await asyncio.to_thread(sync_config_of, prod_apps, prod_core, core, name, ns)
                    await asyncio.to_thread(sync_from_prod, prod_apps, apps, name, ns)
                    # A broken release never finishes rolling out, so don't wait the full time.
                    await self._wait_rollout(name, ns, min(self.s.settle_timeout_s, 60.0))
                await self._wait_for_incident(name, ns)
                before, before_restarts = await self._observe(name, ns)
                change = await asyncio.to_thread(
                    apply_action, apps, core, proposal, self.s.namespace, prod_apps
                )
                settled = await self._wait_rollout(name, ns)
                after, after_restarts = await self._observe(name, ns)
            except UnsupportedActionError as e:
                return result(DryRunOutcome.INCONCLUSIVE, reason=str(e))
            except UnknownClusterError:
                raise
            except Exception as e:  # twin API down, network error, missing deployment
                logger.warning("twin unavailable for %s: %s", proposal.id, e)
                return result(DryRunOutcome.TWIN_UNAVAILABLE, reason=str(e))

        outcome = rules.classify(before, before_restarts, after, after_restarts)
        delta = rules.health_delta(before, after)
        if not settled and outcome == DryRunOutcome.NO_EFFECT:
            outcome = DryRunOutcome.TIMED_OUT
        return result(outcome, delta, change=change, settled=settled)


# ── FidelitySource ──────────────────────────────────────────────────────────────────────


class KubeFidelitySource:
    """Measures the four TFS inputs from both clusters and their Prometheus servers.

    Anything that can't be measured scores as untrustworthy (0 similarity, maximum lag), so a
    blind twin lowers TFS and the gate escalates instead of auto-promoting.
    """

    def __init__(
        self,
        s: KubeSettings,
        clients: KubeClients,
        prod_prom: Optional[PrometheusClient],
        twin_prom: Optional[PrometheusClient],
    ) -> None:
        self.s, self.k, self.prod_prom, self.twin_prom = s, clients, prod_prom, twin_prom
        self._last_infra_restarts: Optional[int] = None

    async def _traffic(self, notes: dict[str, str]) -> float:
        if not (self.prod_prom and self.twin_prom and self.s.traffic_query):
            notes["traffic"] = "no Prometheus traffic query configured"
            return 0.0
        prod = await self.prod_prom.vector(self.s.traffic_query)
        twin = await self.twin_prom.vector(self.s.traffic_query)
        if not prod:
            notes["traffic"] = "no production traffic seen"
            return 0.0
        return round(cosine_similarity(prod, twin), 3)

    def _config_maps(self, cluster: str) -> dict[str, Any]:
        found = self.k.core(cluster).list_namespaced_config_map(self.s.namespace).items
        return {c.metadata.name: (c.data or {}, c.binary_data or {}) for c in found}

    def _config_parity(self) -> float:
        prod_apps, twin_apps = self.k.apps(self.s.prod_cluster), self.k.apps(self.s.twin_cluster)
        prod = {
            d.metadata.name: d for d in prod_apps.list_namespaced_deployment(self.s.namespace).items
        }
        twin = {
            d.metadata.name: d for d in twin_apps.list_namespaced_deployment(self.s.namespace).items
        }
        if not prod:
            return 0.0
        prod_config = self._config_maps(self.s.prod_cluster)
        twin_config = self._config_maps(self.s.twin_cluster)
        same = sum(
            1
            for n, d in prod.items()
            if n in twin
            and comparable_template(prod_apps.api_client, d, prod_config)
            == comparable_template(twin_apps.api_client, twin[n], twin_config)
        )
        return round(same / len(prod), 3)

    async def _data_lag(self, notes: dict[str, str]) -> float:
        if self.twin_prom and self.s.data_lag_query:
            v = await self.twin_prom.scalar(self.s.data_lag_query, {})
            if v is not None:
                return round(v, 1)
        synced_at = await asyncio.to_thread(self._synced_at)
        if synced_at is not None:
            notes["dataFreshness"] = "time since the twin was last resynced from production"
            return round(max(0.0, (datetime.now(timezone.utc) - synced_at).total_seconds()), 1)
        notes["dataFreshness"] = "never resynced and no data-lag metric; assuming stale"
        return 3600.0

    def _synced_at(self) -> Optional[datetime]:
        try:
            ns = self.k.core(self.s.twin_cluster).read_namespace(self.s.namespace)
            raw = (ns.metadata.annotations or {}).get(SYNCED_AT)
            return datetime.fromisoformat(raw) if raw else None
        except Exception:
            return None

    async def resync(self) -> None:
        await asyncio.to_thread(
            resync_namespace,
            self.k.apps(self.s.prod_cluster),
            self.k.core(self.s.prod_cluster),
            self.k.apps(self.s.twin_cluster),
            self.k.core(self.s.twin_cluster),
            self.s.namespace,
        )

    def _stability(self) -> float:
        """Twin infrastructure health: ready nodes and system-pod restarts since last sample."""
        core = self.k.core(self.s.twin_cluster)
        nodes = core.list_node().items
        if not nodes:
            return 0.0
        ready_nodes = sum(
            1
            for n in nodes
            if any(c.type == "Ready" and c.status == "True" for c in n.status.conditions or [])
        )
        infra = core.list_namespaced_pod("kube-system").items
        restarts = sum(_pod_status(p)[2] for p in infra)
        churn = (
            0 if self._last_infra_restarts is None else max(0, restarts - self._last_infra_restarts)
        )
        self._last_infra_restarts = restarts
        return round((ready_nodes / len(nodes)) * (1 - min(1.0, churn / max(1, len(infra)))), 3)

    async def sample(self) -> FidelityInputs:
        notes: dict[str, str] = {}
        traffic = await self._traffic(notes)
        lag = await self._data_lag(notes)
        try:
            parity = await asyncio.to_thread(self._config_parity)
            stability = await asyncio.to_thread(self._stability)
        except Exception as e:
            notes["cluster"] = f"cluster unreachable: {e}"
            parity, stability = 0.0, 0.0
        return FidelityInputs(traffic, parity, lag, stability, source="kube", notes=notes)


# ── ClusterReader ───────────────────────────────────────────────────────────────────────


class KubeClusterReader:
    def __init__(self, s: KubeSettings, clients: KubeClients) -> None:
        self.s, self.k = s, clients

    async def list_clusters(self) -> list[ClusterInfo]:
        out = []
        for name in (self.s.prod_cluster, self.s.twin_cluster):
            try:
                await asyncio.to_thread(self.k.core(name).list_namespace, limit=1)
                reachable = True
            except Exception:
                reachable = False
            twin = name == self.s.twin_cluster
            out.append(
                ClusterInfo(
                    name=name,
                    role="twin" if twin else "prod",
                    reachable=reachable,
                    backend="kube",
                    twinOf=self.s.prod_cluster if twin else None,
                )
            )
        return out

    async def list_nodes(self, cluster: str) -> list[NodeInfo]:
        nodes = (await asyncio.to_thread(self.k.core(cluster).list_node)).items
        return [
            NodeInfo(
                name=n.metadata.name,
                ready=any(
                    c.type == "Ready" and c.status == "True" for c in n.status.conditions or []
                ),
                roles=sorted(
                    k.split("/", 1)[1]
                    for k in (n.metadata.labels or {})
                    if k.startswith("node-role.kubernetes.io/")
                )
                or ["worker"],
                kubeletVersion=n.status.node_info.kubelet_version,
            )
            for n in nodes
        ]

    async def list_deployments(
        self, cluster: str, namespace: Optional[str] = None
    ) -> list[DeploymentInfo]:
        apps = self.k.apps(cluster)
        call = (
            (lambda: apps.list_namespaced_deployment(namespace))
            if namespace
            else apps.list_deployment_for_all_namespaces
        )
        items = (await asyncio.to_thread(call)).items
        return [
            DeploymentInfo(
                name=d.metadata.name,
                namespace=d.metadata.namespace,
                replicas=d.spec.replicas or 0,
                readyReplicas=d.status.ready_replicas or 0,
                image=d.spec.template.spec.containers[0].image,
            )
            for d in items
        ]

    async def list_pods(self, cluster: str, namespace: Optional[str] = None) -> list[PodInfo]:
        core = self.k.core(cluster)
        call = (
            (lambda: core.list_namespaced_pod(namespace))
            if namespace
            else core.list_pod_for_all_namespaces
        )
        pods = (await asyncio.to_thread(call)).items
        out = []
        for p in pods:
            text, ready, restarts = _pod_status(p)
            labels = p.metadata.labels or {}
            out.append(
                PodInfo(
                    name=p.metadata.name,
                    namespace=p.metadata.namespace,
                    deployment=labels.get("app") or labels.get("app.kubernetes.io/name"),
                    node=p.spec.node_name,
                    phase=p.status.phase or "Unknown",
                    status=text,
                    ready=ready,
                    restarts=restarts,
                    image=p.spec.containers[0].image,
                )
            )
        return out

    async def list_events(
        self, cluster: str, namespace: Optional[str] = None, limit: int = 50
    ) -> list[ClusterEvent]:
        core = self.k.core(cluster)
        call = (
            (lambda: core.list_namespaced_event(namespace))
            if namespace
            else core.list_event_for_all_namespaces
        )
        events = (await asyncio.to_thread(call)).items

        def when(e: Any) -> str:
            t = e.last_timestamp or e.event_time or e.metadata.creation_timestamp
            return t.isoformat() if t else ""

        events.sort(key=when, reverse=True)
        return [
            ClusterEvent(
                type=e.type or "Normal",
                reason=e.reason or "",
                message=e.message or "",
                object=f"{(e.involved_object.kind or '').lower()}/{e.involved_object.name}",
                namespace=e.metadata.namespace or "",
                timestamp=when(e) or None,
            )
            for e in events[:limit]
        ]
