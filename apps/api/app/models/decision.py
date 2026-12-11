"""Decision models — PRD §6."""

from __future__ import annotations

from enum import Enum
from typing import Optional, Union

from pydantic import BaseModel, Field


class Verdict(str, Enum):
    AUTO_PROMOTED = "auto_promoted"
    ESCALATED = "escalated"
    REJECTED = "rejected"


class DecidedBy(BaseModel):
    user_id: str = Field(alias="userId")

    model_config = {"populate_by_name": True}


class Decision(BaseModel):
    id: str
    proposal_id: str = Field(alias="proposalId")
    dry_run_result_id: str = Field(alias="dryRunResultId")
    verdict: Verdict
    tfs_at_decision: float = Field(alias="tfsAtDecision")
    threshold_at_decision: float = Field(alias="thresholdAtDecision")
    reason: str
    decided_at: str = Field(alias="decidedAt")
    decided_by: Union[str, DecidedBy] = Field(alias="decidedBy")  # "system" or {userId}

    model_config = {"populate_by_name": True}
