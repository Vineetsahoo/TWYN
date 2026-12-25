"""Audit entry models — PRD §6."""

from __future__ import annotations

from enum import Enum
from typing import Any, Optional, Union

from pydantic import BaseModel, Field


class AuditEntityType(str, Enum):
    INCIDENT = "incident"
    PROPOSAL = "proposal"
    DRY_RUN = "dry_run"
    DECISION = "decision"
    PROMOTION = "promotion"
    POLICY_CHANGE = "policy_change"
    USER = "user"


class AuditActor(BaseModel):
    user_id: str = Field(alias="userId")

    model_config = {"populate_by_name": True}


class AuditEntry(BaseModel):
    id: str
    entity_type: AuditEntityType = Field(alias="entityType")
    entity_id: str = Field(alias="entityId")
    actor: Union[str, AuditActor]  # "system" or {userId}
    action: str
    before: Optional[dict[str, Any]] = None
    after: Optional[dict[str, Any]] = None
    timestamp: str

    model_config = {"populate_by_name": True}
