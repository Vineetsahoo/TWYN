"""Incident management endpoints — PRD §7.2."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.api.deps import (
    can_see_cluster,
    get_current_user,
    permitted_clusters,
    require_role,
    visible_incident,
)
from app.api.v1.proposals import AgentCaller, agent_or_operator
from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User, UserRole
from app.models.decision import DecidedBy, Verdict
from app.models.incident import Incident, IncidentStatus, Severity, TriggerSource
from app.core.events import event_bus
from app.db.store import store
from app.services.audit import try_write_audit

router = APIRouter(prefix="/incidents", tags=["incidents"])


class PaginatedIncidents(BaseModel):
    items: list[Incident]
    total: int
    page: int
    pageSize: int


class CreateIncidentRequest(BaseModel):
    service: str
    cluster: str
    severity: Severity = Severity.P2
    triggerSource: TriggerSource = TriggerSource.ALERT
    rawTelemetryRefs: list[str] = Field(default_factory=list)


@router.get("", response_model=PaginatedIncidents)
async def list_incidents(
    status: Optional[str] = Query(None, description="Filter by status"),
    severity: Optional[str] = Query(None, description="Filter by severity (P1-P4)"),
    service: Optional[str] = Query(None, description="Filter by service name"),
    cluster: Optional[str] = Query(None, description="Filter by cluster"),
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
) -> PaginatedIncidents:
    """List incidents with pagination and filtering."""
    items, total = store.list_incidents(
        status=status,
        severity=severity,
        service=service,
        cluster=cluster,
        page=page,
        page_size=pageSize,
        clusters=permitted_clusters(current_user),
    )
    return PaginatedIncidents(items=items, total=total, page=page, pageSize=pageSize)


@router.get("/{incident_id}", response_model=Incident)
async def get_incident(
    incident_id: str,
    current_user: User = Depends(get_current_user),
) -> Incident:
    """Full incident detail including diagnosis and linked proposal."""
    incident = visible_incident(current_user, incident_id)
    if not incident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Incident {incident_id} not found",
        )
    return incident


@router.post("", response_model=Incident, status_code=status.HTTP_201_CREATED)
async def create_incident(
    req: CreateIncidentRequest,
    caller: AgentCaller = Depends(agent_or_operator),
) -> Incident:
    """Create an incident from an upstream alert or automated trigger.

    Callers: alert webhooks and the agent (X-Twyn-Agent-Token), or a signed-in approver/admin.
    """
    if caller.user and not can_see_cluster(caller.user, req.cluster):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can't open incidents on that cluster")
    incident_id = f"inc-{uuid.uuid4().hex[:6]}"
    now_iso = datetime.now(timezone.utc).isoformat()

    incident = Incident(
        id=incident_id,
        createdAt=now_iso,
        severity=req.severity,
        status=IncidentStatus.DIAGNOSING,
        service=req.service,
        cluster=req.cluster,
        triggerSource=req.triggerSource,
        rawTelemetryRefs=req.rawTelemetryRefs,
    )
    store.add_incident(incident)

    # Log audit entry
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.INCIDENT,
            entityId=incident.id,
            actor={"userId": caller.user.id} if caller.user else "system",
            action="incident.created",
            after=incident.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    # Broadcast on WebSocket
    await event_bus.publish("incident.created", incident.model_dump(by_alias=True))

    return incident


@router.post("/{incident_id}/cancel", response_model=Incident)
async def cancel_incident(
    incident_id: str,
    current_user: User = Depends(require_role(UserRole.ADMIN, UserRole.APPROVER)),
) -> Incident:
    """Abort an in-flight remediation. Requires admin or approver role."""
    incident = visible_incident(current_user, incident_id)
    if not incident:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Incident {incident_id} not found",
        )

    before = incident.model_dump(by_alias=True)
    incident.status = IncidentStatus.REJECTED
    store.update_incident(incident)

    # A fix waiting for approval must not be approvable any more.
    proposals = {p.id for p in store.list_proposals_for_incident(incident.id)}
    for d in store.all_decisions():
        if d.proposal_id in proposals and d.verdict == Verdict.ESCALATED:
            closed = d.model_copy(
                update={
                    "verdict": Verdict.REJECTED,
                    "decided_by": DecidedBy(userId=current_user.id),
                    "reason": f"Remediation cancelled by {current_user.display_name}",
                    "decided_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            store.update_decision(closed)
            try_write_audit(
                AuditEntityType.DECISION,
                d.id,
                "decision.cancelled",
                current_user,
                before=d.model_dump(by_alias=True),
                after=closed.model_dump(by_alias=True),
            )
            await event_bus.publish("decision.made", closed.model_dump(by_alias=True))

    now_iso = datetime.now(timezone.utc).isoformat()
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.INCIDENT,
            entityId=incident.id,
            actor={"userId": current_user.id},
            action="incident.cancelled",
            before=before,
            after=incident.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish(
        "incident.updated",
        {"incidentId": incident.id, "status": incident.status.value, "cancelledBy": current_user.id,
         "cluster": incident.cluster},
    )

    return incident
