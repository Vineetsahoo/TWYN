"""Contracts between the twin (Person 2) and the control plane (Person 3).

Each interface has a fake version behind it (or, for production, is simply off), so every
track can build and demo in parallel:

* ``DryRunner.run_dry_run(proposal) -> DryRunResult``: apply a fix in the twin and say
  whether it worked.
* ``FidelitySource.sample() -> FidelityInputs``: the four Twin Fidelity Score inputs.
* ``ClusterReader``: read-only inventory of a cluster for the admin Cluster page.
* ``ProductionHealth.sample(proposal)``: whether production recovered after a fix.

``app.twin.provider`` picks the fake or the real implementation from ``TWYN_TWIN_BACKEND``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional, Protocol

from app.models.cluster import ClusterEvent, ClusterInfo, DeploymentInfo, NodeInfo, PodInfo
from app.models.dry_run import DryRunResult
from app.models.proposal import FixProposal


@dataclass(frozen=True)
class FidelityInputs:
    """Raw TFS inputs. ``app.services.trust_scorer.compute_tfs`` turns them into a score."""

    traffic_similarity: float  # 0..1, how closely twin traffic matches production
    config_parity: float  # 0..1, share of deployment specs that match production
    data_freshness_seconds: float  # replica lag behind production data
    twin_stability: float  # 0..1, 1 means no pod churn in the twin
    source: str = "fake"
    notes: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class HealthSnapshot:
    """Health of one deployment at one moment, in the twin or in production."""

    desired_replicas: int
    ready_replicas: int
    restart_count: int
    error_rate: Optional[float] = None  # 0..1, from Prometheus when available
    latency_p99_ms: Optional[float] = None
    # Live pods, when known. A bad release under a rolling update keeps the old pods ready next
    # to a crashing new one, so readiness is measured against every pod, not just the target.
    pod_count: Optional[int] = None
    # Pods stuck crashing or failing to start (CrashLoopBackOff, OOMKilled, ImagePullBackOff...).
    # Counted directly because back-off can leave a broken pod without a new restart for minutes.
    crashing_pods: int = 0

    @property
    def ready_ratio(self) -> float:
        expected = max(self.desired_replicas, self.pod_count or 0)
        if expected <= 0:
            return 0.0
        return min(1.0, self.ready_replicas / expected)


class DryRunner(Protocol):
    async def run_dry_run(self, proposal: FixProposal, current_tfs: float) -> DryRunResult:
        """Apply ``proposal`` in the twin, measure health before and after, return the result.

        Must never raise for twin problems: an unreachable twin is reported as
        ``twin_unavailable`` so the decision gate escalates.
        """
        ...


class FidelitySource(Protocol):
    async def sample(self) -> FidelityInputs: ...

    async def resync(self) -> None:
        """Refresh the twin from production (config and data); the next sample reflects it."""
        ...


class ClusterReader(Protocol):
    """Read-only. Nothing here may change a cluster."""

    async def list_clusters(self) -> list[ClusterInfo]: ...

    async def list_nodes(self, cluster: str) -> list[NodeInfo]: ...

    async def list_deployments(
        self, cluster: str, namespace: Optional[str] = None
    ) -> list[DeploymentInfo]: ...

    async def list_pods(self, cluster: str, namespace: Optional[str] = None) -> list[PodInfo]: ...

    async def list_events(
        self, cluster: str, namespace: Optional[str] = None, limit: int = 50
    ) -> list[ClusterEvent]: ...


class ProductionHealth(Protocol):
    """Read-only. How the deployment a fix changed is doing in production."""

    async def sample(self, proposal: FixProposal) -> tuple[HealthSnapshot, bool]:
        """Its health right now, and whether its rollout has finished. Raises if unreachable."""
        ...


class UnknownClusterError(KeyError):
    """The cluster name is not one Twyn manages."""
