"""Fake twin: the behaviour Twyn had before a real twin existed, behind the new contracts.

Used by default (``TWYN_TWIN_BACKEND=fake``), in tests and in demos without a cluster.
"""

from __future__ import annotations

import random
import uuid
from datetime import datetime, timezone
from typing import Optional

from app.db.store import store
from app.models.cluster import ClusterEvent, ClusterInfo, DeploymentInfo, NodeInfo, PodInfo
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.proposal import FixProposal
from app.twin.contracts import FidelityInputs, UnknownClusterError


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class FakeDryRunner:
    """Twinnable fixes always "work"; non-twinnable ones are inconclusive."""

    async def run_dry_run(self, proposal: FixProposal, current_tfs: float) -> DryRunResult:
        now = _now()
        if not proposal.twinnable:
            outcome, delta = DryRunOutcome.INCONCLUSIVE, {}
        else:
            outcome = DryRunOutcome.CONFIRMED_FIX
            delta = {
                "error_rate": -0.15,
                "latency_p99_ms": -320.0,
                "cpu_utilization": -0.25,
                "restart_count": 0.0,
            }
        return DryRunResult(
            id=f"dr-{uuid.uuid4().hex[:6]}",
            proposalId=proposal.id,
            startedAt=now,
            completedAt=now,
            outcome=outcome,
            healthDelta=delta,
            tfsAtDecision=current_tfs,
        )


class FakeFidelitySource:
    """Small random drift around the last stored snapshot; a resync gives one fresh sample."""

    def __init__(self) -> None:
        self._just_resynced = False

    async def resync(self) -> None:
        self._just_resynced = True

    async def sample(self) -> FidelityInputs:
        if self._just_resynced:
            self._just_resynced = False
            return FidelityInputs(
                traffic_similarity=round(random.uniform(0.92, 0.98), 3),
                config_parity=round(random.uniform(0.97, 1.0), 3),
                data_freshness_seconds=round(random.uniform(10.0, 30.0), 1),
                twin_stability=round(random.uniform(0.92, 0.99), 3),
                source="fake",
            )
        latest = store.get_latest_tfs()
        traffic = latest.traffic_similarity if latest else 0.91
        config = latest.config_parity if latest else 0.95
        stability = latest.twin_stability if latest else 0.88
        return FidelityInputs(
            traffic_similarity=round(
                max(0.70, min(0.99, traffic + random.uniform(-0.02, 0.02))), 3
            ),
            config_parity=round(max(0.80, min(1.0, config + random.uniform(-0.01, 0.01))), 3),
            data_freshness_seconds=round(random.uniform(90.0, 360.0), 1),
            twin_stability=round(max(0.75, min(0.99, stability + random.uniform(-0.02, 0.02))), 3),
            source="fake",
        )


# Same inventory as the dashboard's preview data, so both look alike.
_DEPLOYMENTS = [
    ("payment-service", "production", 3, "v2.14.2"),
    ("order-gateway", "production", 4, "v3.8.0"),
    ("user-auth-service", "production", 3, "v1.22.1"),
    ("notification-worker", "production", 3, "v0.9.4"),
    ("search-indexer", "production", 4, "v4.1.0"),
    ("billing-service", "production", 2, "v5.2.0"),
    ("email-dispatcher", "production", 2, "v2.3.7"),
    ("inventory-service", "production", 3, "v2.9.1"),
    ("api-gateway", "edge", 3, "v6.0.2"),
    ("analytics-collector", "data", 2, "v1.4.0"),
]
_NODES = {
    "prod-eu-1": ["ip-10-0-1-21", "ip-10-0-1-34", "ip-10-0-2-17", "ip-10-0-2-40"],
    "twin-eu-1": ["twin-node-a", "twin-node-b", "twin-node-c"],
}


class FakeClusterReader:
    def __init__(self, prod: str = "prod-eu-1", twin: str = "twin-eu-1") -> None:
        self.prod, self.twin = prod, twin

    def _check(self, cluster: str) -> None:
        if cluster not in (self.prod, self.twin):
            raise UnknownClusterError(cluster)

    async def list_clusters(self) -> list[ClusterInfo]:
        return [
            ClusterInfo(name=self.prod, role="prod", reachable=True, backend="fake"),
            ClusterInfo(
                name=self.twin, role="twin", reachable=True, backend="fake", twinOf=self.prod
            ),
        ]

    async def list_nodes(self, cluster: str) -> list[NodeInfo]:
        self._check(cluster)
        names = _NODES.get(cluster, ["node-a"])
        return [
            NodeInfo(name=n, ready=True, roles=["worker"], kubeletVersion="v1.31.0") for n in names
        ]

    async def list_deployments(
        self, cluster: str, namespace: Optional[str] = None
    ) -> list[DeploymentInfo]:
        self._check(cluster)
        return [
            DeploymentInfo(name=n, namespace=ns, replicas=r, readyReplicas=r, image=img)
            for n, ns, r, img in _DEPLOYMENTS
            if namespace is None or ns == namespace
        ]

    async def list_pods(self, cluster: str, namespace: Optional[str] = None) -> list[PodInfo]:
        nodes = _NODES.get(cluster, ["node-a"])
        pods: list[PodInfo] = []
        for di, d in enumerate(await self.list_deployments(cluster, namespace)):
            for k in range(d.replicas):
                suffix = uuid.uuid5(uuid.NAMESPACE_DNS, d.name + cluster + str(k)).hex[:10]
                pods.append(
                    PodInfo(
                        name=f"{d.name}-{suffix}",
                        namespace=d.namespace,
                        deployment=d.name,
                        node=nodes[(di + k) % len(nodes)],
                        phase="Running",
                        status="Running",
                        ready=True,
                        restarts=0,
                        image=d.image,
                    )
                )
        return pods

    async def list_events(
        self, cluster: str, namespace: Optional[str] = None, limit: int = 50
    ) -> list[ClusterEvent]:
        self._check(cluster)
        return []
