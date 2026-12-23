"""Read-only cluster inventory for the admin Cluster page (work split: Person 2, item 5).

Every endpoint only reads. Fixes reach a cluster through dry-runs (twin) or promotions
(production), never through this API.
"""

from __future__ import annotations

from typing import Awaitable, Callable, Optional, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import can_see_cluster, get_current_user
from app.models.auth import User
from app.models.cluster import ClusterEvent, ClusterInfo, DeploymentInfo, NodeInfo, PodInfo
from app.twin.contracts import UnknownClusterError
from app.twin.provider import get_cluster_reader

router = APIRouter(prefix="/clusters", tags=["clusters"])

T = TypeVar("T")


async def _visible(user: User) -> list[ClusterInfo]:
    """Clusters the user may see: their own, plus the twin of each."""
    return [
        c for c in await get_cluster_reader().list_clusters()
        if can_see_cluster(user, c.name) or (c.twin_of and can_see_cluster(user, c.twin_of))
    ]


async def _read(call: Callable[[], Awaitable[T]], cluster: str, user: User) -> T:
    if cluster not in {c.name for c in await _visible(user)}:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Cluster {cluster} not found")
    try:
        return await call()
    except UnknownClusterError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Cluster {cluster} not found")
    except Exception as e:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, f"Cluster {cluster} unreachable: {e}"
        )


@router.get("", response_model=list[ClusterInfo])
async def list_clusters(current_user: User = Depends(get_current_user)) -> list[ClusterInfo]:
    """The production cluster and its twin, and whether each is reachable."""
    return await _visible(current_user)


@router.get("/{cluster}/nodes", response_model=list[NodeInfo])
async def list_nodes(
    cluster: str, current_user: User = Depends(get_current_user)
) -> list[NodeInfo]:
    return await _read(lambda: get_cluster_reader().list_nodes(cluster), cluster, current_user)


@router.get("/{cluster}/deployments", response_model=list[DeploymentInfo])
async def list_deployments(
    cluster: str,
    namespace: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
) -> list[DeploymentInfo]:
    return await _read(lambda: get_cluster_reader().list_deployments(cluster, namespace), cluster, current_user)


@router.get("/{cluster}/pods", response_model=list[PodInfo])
async def list_pods(
    cluster: str,
    namespace: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
) -> list[PodInfo]:
    return await _read(lambda: get_cluster_reader().list_pods(cluster, namespace), cluster, current_user)


@router.get("/{cluster}/events", response_model=list[ClusterEvent])
async def list_events(
    cluster: str,
    namespace: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=500),
    current_user: User = Depends(get_current_user),
) -> list[ClusterEvent]:
    return await _read(lambda: get_cluster_reader().list_events(cluster, namespace, limit), cluster, current_user)
