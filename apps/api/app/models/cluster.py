"""Read-only cluster inventory models (work split: Person 2 / Person 3 contract).

These shapes back the admin Cluster page. They mirror what the dashboard's preview data
(`apps/web/src/features/cluster/data.ts`) already renders, so the page can switch from
preview data to this API without changing its layout.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

ClusterRole = Literal["prod", "twin"]


class ClusterInfo(BaseModel):
    name: str
    role: ClusterRole
    reachable: bool
    backend: str  # "fake" | "kube"
    twin_of: Optional[str] = Field(default=None, alias="twinOf")

    model_config = {"populate_by_name": True}


class NodeInfo(BaseModel):
    name: str
    ready: bool
    roles: list[str] = Field(default_factory=list)
    kubelet_version: str = Field(default="", alias="kubeletVersion")

    model_config = {"populate_by_name": True}


class DeploymentInfo(BaseModel):
    name: str
    namespace: str
    replicas: int
    ready_replicas: int = Field(alias="readyReplicas")
    image: str

    model_config = {"populate_by_name": True}


class PodInfo(BaseModel):
    name: str
    namespace: str
    deployment: Optional[str] = None
    node: Optional[str] = None
    phase: str
    status: str  # Running, CrashLoopBackOff, OOMKilled, Pending, ...
    ready: bool
    restarts: int
    image: str

    model_config = {"populate_by_name": True}


class ClusterEvent(BaseModel):
    type: str  # Normal | Warning
    reason: str
    message: str
    object: str
    namespace: str
    timestamp: Optional[str] = None

    model_config = {"populate_by_name": True}
