"""Pick the fake or the real twin from the environment.

``TWYN_TWIN_BACKEND=fake`` (default) needs nothing. ``TWYN_TWIN_BACKEND=kube`` needs the
``twin`` extra (``pip install -e ".[twin]"``) and a kubeconfig with both contexts; see
``infra/README.md``.
"""

from __future__ import annotations

import os
from functools import lru_cache
from typing import TYPE_CHECKING, Optional

from app.twin.contracts import ClusterReader, DryRunner, FidelitySource, ProductionHealth
from app.twin.fake import FakeClusterReader, FakeDryRunner, FakeFidelitySource

if TYPE_CHECKING:
    from app.services.promotion import ProductionApplier


def _env(name: str, default: Optional[str] = None) -> Optional[str]:
    v = os.getenv(name)
    return v if v not in (None, "") else default


def backend() -> str:
    return (_env("TWYN_TWIN_BACKEND", "fake") or "fake").lower()


@lru_cache
def _kube():
    from app.twin.kube import KubeClients, KubeSettings
    from app.twin.prometheus import PrometheusClient

    s = KubeSettings(
        prod_cluster=_env("TWYN_PROD_CLUSTER", "twyn-prod"),
        twin_cluster=_env("TWYN_TWIN_CLUSTER", "twyn-twin"),
        prod_context=_env("TWYN_PROD_CONTEXT", "kind-twyn-prod"),
        twin_context=_env("TWYN_TWIN_CONTEXT", "kind-twyn-twin"),
        namespace=_env("TWYN_WORKLOAD_NAMESPACE", "production"),
        settle_timeout_s=float(_env("TWYN_DRY_RUN_SETTLE_SECONDS", "180")),
        observe_window_s=float(_env("TWYN_DRY_RUN_OBSERVE_SECONDS", "30")),
        reproduce_timeout_s=float(_env("TWYN_DRY_RUN_REPRODUCE_SECONDS", "60")),
        sync_before_dry_run=_env("TWYN_SYNC_BEFORE_DRY_RUN", "true").lower() == "true",
        prod_prometheus_url=_env("TWYN_PROD_PROMETHEUS_URL"),
        twin_prometheus_url=_env("TWYN_TWIN_PROMETHEUS_URL"),
        error_rate_query=_env("TWYN_ERROR_RATE_QUERY"),
        latency_p99_query=_env("TWYN_LATENCY_P99_QUERY"),
        traffic_query=_env("TWYN_TRAFFIC_QUERY"),
        data_lag_query=_env("TWYN_DATA_LAG_QUERY"),
    )
    clients = KubeClients({s.prod_cluster: s.prod_context, s.twin_cluster: s.twin_context})
    prod_prom = PrometheusClient(s.prod_prometheus_url) if s.prod_prometheus_url else None
    twin_prom = PrometheusClient(s.twin_prometheus_url) if s.twin_prometheus_url else None
    return s, clients, prod_prom, twin_prom


@lru_cache
def get_dry_runner() -> DryRunner:
    if backend() == "kube":
        from app.twin.kube import KubeDryRunner

        s, clients, _, twin_prom = _kube()
        return KubeDryRunner(s, clients, twin_prom)
    return FakeDryRunner()


def get_production_applier() -> Optional[ProductionApplier]:
    """What changes production, or None to keep only recording promotions."""
    if backend() != "kube":
        return None
    from app.twin.applier import KubeProductionApplier

    s, clients, _, _ = _kube()
    return KubeProductionApplier(s, clients)


def get_production_health() -> Optional[ProductionHealth]:
    """How to see if a fix worked in production, or None when fixes are only recorded."""
    if backend() != "kube":
        return None
    from app.twin.applier import KubeProductionHealth

    s, clients, prod_prom, _ = _kube()
    return KubeProductionHealth(s, clients, prod_prom)


@lru_cache
def get_fidelity_source() -> FidelitySource:
    if backend() == "kube":
        from app.twin.kube import KubeFidelitySource

        s, clients, prod_prom, twin_prom = _kube()
        return KubeFidelitySource(s, clients, prod_prom, twin_prom)
    return FakeFidelitySource()


@lru_cache
def get_cluster_reader() -> ClusterReader:
    if backend() == "kube":
        from app.twin.kube import KubeClusterReader

        s, clients, _, _ = _kube()
        return KubeClusterReader(s, clients)
    return FakeClusterReader()
