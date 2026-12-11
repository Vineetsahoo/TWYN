"""Policy models — PRD §6."""

from __future__ import annotations

from pydantic import BaseModel, Field


class PolicyWeights(BaseModel):
    traffic: float = Field(ge=0, le=1)
    config_parity: float = Field(ge=0, le=1, alias="configParity")
    data_freshness: float = Field(ge=0, le=1, alias="dataFreshness")
    stability: float = Field(ge=0, le=1)

    model_config = {"populate_by_name": True}


class Policy(BaseModel):
    tfs_threshold: float = Field(ge=0, le=1, alias="tfsThreshold")
    weights: PolicyWeights
    escalation_sla_minutes: int = Field(alias="escalationSlaMinutes")
    non_twinnable_action_types: list[str] = Field(
        default_factory=list, alias="nonTwinnableActionTypes"
    )

    model_config = {"populate_by_name": True}


class PolicyVersion(BaseModel):
    version: int
    policy: Policy
    changed_at: str = Field(alias="changedAt")
    changed_by: str = Field(alias="changedBy")
    change_description: str = Field(alias="changeDescription")

    model_config = {"populate_by_name": True}
