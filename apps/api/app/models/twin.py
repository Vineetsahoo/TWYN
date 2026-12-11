"""Twin fidelity models — PRD §6 + §9."""

from __future__ import annotations

from pydantic import BaseModel, Field


class TwinFidelitySnapshot(BaseModel):
    timestamp: str
    traffic_similarity: float = Field(ge=0, le=1, alias="trafficSimilarity")
    config_parity: float = Field(ge=0, le=1, alias="configParity")
    data_freshness_seconds: float = Field(alias="dataFreshnessSeconds")
    twin_stability: float = Field(ge=0, le=1, alias="twinStability")
    tfs: float = Field(ge=0, le=1)

    model_config = {"populate_by_name": True}


class TwinStatus(BaseModel):
    cluster: str
    tfs: float
    components: dict[str, float]
    threshold: float
    last_resync_at: str = Field(alias="lastResyncAt")

    model_config = {"populate_by_name": True}


class DriftReport(BaseModel):
    cluster: str
    generated_at: str = Field(alias="generatedAt")
    drift_sources: list[DriftSource] = Field(default_factory=list, alias="driftSources")
    summary: str

    model_config = {"populate_by_name": True}


class DriftSource(BaseModel):
    component: str
    description: str
    severity: str  # "low" | "medium" | "high"
    current_value: float = Field(alias="currentValue")
    expected_value: float = Field(alias="expectedValue")

    model_config = {"populate_by_name": True}
