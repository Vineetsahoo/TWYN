"""Promotion models — PRD §6."""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class PromotionStatus(str, Enum):
    APPLIED = "applied"
    ROLLED_BACK = "rolled_back"
    FAILED = "failed"


class Promotion(BaseModel):
    id: str
    decision_id: str = Field(alias="decisionId")
    applied_at: str = Field(alias="appliedAt")
    status: PromotionStatus
    rollback_of: Optional[str] = Field(default=None, alias="rollbackOf")

    model_config = {"populate_by_name": True}
