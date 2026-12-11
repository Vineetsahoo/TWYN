"""Dry-run result models — PRD §6."""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class DryRunOutcome(str, Enum):
    CONFIRMED_FIX = "confirmed_fix"
    NO_EFFECT = "no_effect"
    MADE_WORSE = "made_worse"
    INCONCLUSIVE = "inconclusive"
    TIMED_OUT = "timed_out"
    TWIN_UNAVAILABLE = "twin_unavailable"


class DryRunResult(BaseModel):
    id: str
    proposal_id: str = Field(alias="proposalId")
    started_at: str = Field(alias="startedAt")
    completed_at: Optional[str] = Field(default=None, alias="completedAt")
    outcome: DryRunOutcome
    health_delta: dict[str, float] = Field(default_factory=dict, alias="healthDelta")
    tfs_at_decision: float = Field(alias="tfsAtDecision")

    model_config = {"populate_by_name": True}
