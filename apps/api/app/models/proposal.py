"""Fix proposal models — PRD §6."""

from __future__ import annotations

from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel, Field


class ActionType(str, Enum):
    RESTART_POD = "restart_pod"
    ROLLBACK_DEPLOYMENT = "rollback_deployment"
    SCALE = "scale"
    PATCH_CONFIG = "patch_config"
    CUSTOM_SCRIPT = "custom_script"


class FixProposal(BaseModel):
    id: str
    incident_id: str = Field(alias="incidentId")
    action_type: ActionType = Field(alias="actionType")
    action_payload: dict[str, Any] = Field(default_factory=dict, alias="actionPayload")
    twinnable: bool = True
    created_at: str = Field(alias="createdAt")

    model_config = {"populate_by_name": True}
