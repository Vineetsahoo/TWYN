"""Incident and Diagnosis models — PRD §6."""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class Severity(str, Enum):
    P1 = "P1"
    P2 = "P2"
    P3 = "P3"
    P4 = "P4"


class IncidentStatus(str, Enum):
    DIAGNOSING = "diagnosing"
    PROPOSAL_READY = "proposal_ready"
    DRY_RUNNING = "dry_running"
    AWAITING_APPROVAL = "awaiting_approval"
    PROMOTED = "promoted"
    REJECTED = "rejected"
    RESOLVED = "resolved"
    FAILED = "failed"


class TriggerSource(str, Enum):
    ALERT = "alert"
    CHAOS_TEST = "chaos_test"
    MANUAL = "manual"


class ReasoningStep(BaseModel):
    step: int
    action: str
    observation: str
    reasoning: str
    timestamp: str


class Diagnosis(BaseModel):
    root_cause: str = Field(alias="rootCause")
    confidence: float = Field(ge=0, le=1)
    reasoning_trace: list[ReasoningStep] = Field(default_factory=list, alias="reasoningTrace")
    proposal_id: Optional[str] = Field(default=None, alias="proposalId")

    model_config = {"populate_by_name": True}


class Incident(BaseModel):
    id: str
    created_at: str = Field(alias="createdAt")
    severity: Severity
    status: IncidentStatus
    service: str
    cluster: str
    trigger_source: TriggerSource = Field(alias="triggerSource")
    raw_telemetry_refs: list[str] = Field(default_factory=list, alias="rawTelemetryRefs")
    diagnosis: Optional[Diagnosis] = None

    model_config = {"populate_by_name": True}


class IncidentSummary(BaseModel):
    """Lightweight incident for list views."""

    id: str
    created_at: str = Field(alias="createdAt")
    severity: Severity
    status: IncidentStatus
    service: str
    cluster: str
    trigger_source: TriggerSource = Field(alias="triggerSource")
    root_cause: Optional[str] = Field(default=None, alias="rootCause")

    model_config = {"populate_by_name": True}
