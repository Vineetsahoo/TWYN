"""Fix proposals and dry-run execution — PRD §7.3.

Also the interface the agent (Person 1) uses to report its work: reasoning steps as it
goes, then a diagnosis with a fix proposal.
"""

from __future__ import annotations

import hmac
import os
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from app.api.deps import (
    get_current_user,
    require_role,
    user_from_token,
    visible_incident,
    visible_proposal,
)
from app.api.errors import http_error
from app.core.events import event_bus
from app.db.store import store
from app.models.audit import AuditEntityType
from app.models.auth import User, UserRole
from app.models.dry_run import DryRunResult
from app.models.incident import Diagnosis, IncidentStatus, ReasoningStep
from app.models.proposal import ActionType, FixProposal
from app.services import remediation
from app.services.audit import now_iso, try_write_audit
from app.services.promotion import PromotionRefused

router = APIRouter(tags=["proposals"])

_optional_bearer = HTTPBearer(auto_error=False)


class AgentCaller(BaseModel):
    """Who is reporting agent work: the agent's service token, or an approver/admin."""

    user: Optional[User] = None

    @property
    def label(self) -> str:
        return self.user.username if self.user else "agent"


async def agent_or_operator(
    x_twyn_agent_token: Optional[str] = Header(None),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_optional_bearer),
) -> AgentCaller:
    expected = os.getenv("TWYN_AGENT_TOKEN", "")
    if expected and x_twyn_agent_token and hmac.compare_digest(expected, x_twyn_agent_token):
        return AgentCaller()
    if credentials:
        user = user_from_token(credentials.credentials)
        if user.role in (UserRole.ADMIN, UserRole.APPROVER):
            return AgentCaller(user=user)
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Required role: admin, approver")
    raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Agent token or sign-in required")


class ReasoningStepIn(BaseModel):
    action: str = Field(..., min_length=1)
    observation: str = ""
    reasoning: str = ""


class ProposalIn(BaseModel):
    root_cause: str = Field(..., alias="rootCause", min_length=3)
    confidence: float = Field(..., ge=0, le=1)
    action_type: ActionType = Field(..., alias="actionType")
    action_payload: dict[str, Any] = Field(default_factory=dict, alias="actionPayload")
    # The agent's own twinnability check. Policy can only make a fix less twinnable.
    twinnable: bool = True

    model_config = {"populate_by_name": True}


class DryRunJob(BaseModel):
    proposal_id: str = Field(alias="proposalId")
    incident_id: str = Field(alias="incidentId")
    status: str = "running"
    started_at: str = Field(alias="startedAt")

    model_config = {"populate_by_name": True}


@router.get("/incidents/{incident_id}/proposals", response_model=list[FixProposal])
async def list_proposals_for_incident(
    incident_id: str,
    current_user: User = Depends(get_current_user),
) -> list[FixProposal]:
    visible_incident(current_user, incident_id)
    return store.list_proposals_for_incident(incident_id)


@router.post(
    "/incidents/{incident_id}/diagnosis/steps",
    response_model=ReasoningStep,
    status_code=status.HTTP_201_CREATED,
)
async def add_reasoning_step(
    incident_id: str,
    step_in: ReasoningStepIn,
    caller: AgentCaller = Depends(agent_or_operator),
) -> ReasoningStep:
    """The agent reports one reasoning step; the dashboard shows it live."""
    incident = store.get_incident(incident_id)
    if not incident:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Incident {incident_id} not found")
    if incident.status != IncidentStatus.DIAGNOSING:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Incident is {incident.status.value}")
    diagnosis = incident.diagnosis or Diagnosis(rootCause="(diagnosing)", confidence=0.0)
    step = ReasoningStep(
        step=len(diagnosis.reasoning_trace) + 1, timestamp=now_iso(), **step_in.model_dump()
    )
    diagnosis.reasoning_trace.append(step)
    incident.diagnosis = diagnosis
    store.update_incident(incident)
    await event_bus.publish(
        "diagnosis.step",
        {
            "incidentId": incident.id,
            "cluster": incident.cluster,
            "step": step.model_dump(by_alias=True),
        },
    )
    return step


@router.post(
    "/incidents/{incident_id}/proposals",
    response_model=FixProposal,
    status_code=status.HTTP_201_CREATED,
)
async def submit_proposal(
    incident_id: str,
    body: ProposalIn,
    caller: AgentCaller = Depends(agent_or_operator),
) -> FixProposal:
    """The agent finishes its diagnosis and proposes a fix."""
    incident = store.get_incident(incident_id)
    if not incident:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Incident {incident_id} not found")
    if incident.status != IncidentStatus.DIAGNOSING:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Incident is {incident.status.value}")

    policy = store.get_policy()
    blocked = set(policy.non_twinnable_action_types) if policy else set()
    now = now_iso()
    proposal = FixProposal(
        id=f"prop-{uuid.uuid4().hex[:8]}",
        incidentId=incident.id,
        actionType=body.action_type,
        actionPayload=body.action_payload,
        twinnable=body.twinnable and body.action_type.value not in blocked,
        createdAt=now,
    )
    store.add_proposal(proposal)

    trace = incident.diagnosis.reasoning_trace if incident.diagnosis else []
    incident.diagnosis = Diagnosis(
        rootCause=body.root_cause,
        confidence=body.confidence,
        reasoningTrace=trace,
        proposalId=proposal.id,
    )
    incident.status = IncidentStatus.PROPOSAL_READY
    store.update_incident(incident)

    try_write_audit(
        AuditEntityType.PROPOSAL,
        proposal.id,
        "proposal.created",
        caller.user or "system",
        after={**proposal.model_dump(by_alias=True), "submittedBy": caller.label},
    )
    await event_bus.publish(
        "incident.updated",
        {
            "incidentId": incident.id,
            "status": incident.status.value,
            "proposalId": proposal.id,
            "cluster": incident.cluster,
        },
    )
    return proposal


@router.get("/proposals/{proposal_id}", response_model=FixProposal)
async def get_proposal(
    proposal_id: str,
    current_user: User = Depends(get_current_user),
) -> FixProposal:
    proposal, _ = visible_proposal(current_user, proposal_id)
    return proposal


@router.post(
    "/proposals/{proposal_id}/dry-run",
    response_model=DryRunJob | DryRunResult,
    status_code=status.HTTP_202_ACCEPTED,
    responses={200: {"model": DryRunResult}, 409: {"description": "Deployment is busy"}},
)
async def trigger_dry_run(
    proposal_id: str,
    response: Response,
    wait: bool = Query(False, description="Run inline and return the result (slow on a real twin)"),
    current_user: User = Depends(require_role(UserRole.APPROVER, UserRole.ADMIN)),
):
    """Dry-run a proposal in the digital twin, then run the decision gate.

    Returns 202 at once with the job; the result follows as ``dry_run.completed`` and
    ``decision.made`` events. ``?wait=true`` runs it inline and returns the result.
    """
    proposal, incident = visible_proposal(current_user, proposal_id)
    try:
        key = await remediation.begin(proposal, incident, current_user)
        if wait:
            dry_run, _ = await remediation.dry_run_and_decide(proposal, incident, current_user, key)
            response.status_code = status.HTTP_200_OK
            return dry_run
        remediation.start_dry_run_job(proposal, incident, current_user, key)
    except PromotionRefused as e:
        raise http_error(e)
    return DryRunJob(proposalId=proposal.id, incidentId=proposal.incident_id, startedAt=now_iso())


@router.get("/proposals/{proposal_id}/dry-run-result", response_model=DryRunResult)
async def get_dry_run_result(
    proposal_id: str,
    current_user: User = Depends(get_current_user),
) -> DryRunResult:
    """The latest dry-run result for a proposal (404 while none has finished)."""
    visible_proposal(current_user, proposal_id)
    dry_run = store.get_dry_run_for_proposal(proposal_id)
    if not dry_run:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No dry-run result found for proposal {proposal_id}",
        )
    return dry_run
