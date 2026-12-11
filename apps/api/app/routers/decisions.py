"""Decisions and human-in-the-loop approval endpoints — PRD §7.5."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.middleware.auth import get_current_user, require_role
from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User, UserRole
from app.models.decision import DecidedBy, Decision, Verdict
from app.models.incident import IncidentStatus
from app.models.promotion import Promotion, PromotionStatus
from app.services.event_bus import event_bus
from app.store import store

router = APIRouter(prefix="/decisions", tags=["decisions"])


class PaginatedDecisions(BaseModel):
    items: list[Decision]
    total: int
    page: int
    pageSize: int


class RejectRequest(BaseModel):
    reason: str = Field(..., min_length=3, description="Mandatory rationale for rejection")


class OverrideRequest(BaseModel):
    verdict: Verdict = Field(..., description="Target override verdict (auto_promoted or rejected)")
    reason: str = Field(..., min_length=5, description="Administrative override justification")


@router.get("", response_model=PaginatedDecisions)
async def list_decisions(
    verdict: Optional[str] = Query(None, description="Filter by verdict: auto_promoted, escalated, rejected"),
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
) -> PaginatedDecisions:
    """List decisions with pagination and verdict filtering."""
    items, total = store.list_decisions(
        verdict=verdict,
        page=page,
        page_size=pageSize,
    )
    return PaginatedDecisions(items=items, total=total, page=page, pageSize=pageSize)


@router.get("/{decision_id}", response_model=Decision)
async def get_decision(
    decision_id: str,
    current_user: User = Depends(get_current_user),
) -> Decision:
    """Retrieve decision details with full TFS breakdown and twin evidence."""
    decision = store.get_decision(decision_id)
    if not decision:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Decision {decision_id} not found",
        )
    return decision


@router.post("/{decision_id}/approve", response_model=Decision)
async def approve_decision(
    decision_id: str,
    current_user: User = Depends(require_role(UserRole.APPROVER, UserRole.ADMIN)),
) -> Decision:
    """Human approves an escalated decision (Role: approver or admin)."""
    decision = store.get_decision(decision_id)
    if not decision:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Decision {decision_id} not found",
        )

    if decision.verdict != Verdict.ESCALATED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot approve decision with verdict: {decision.verdict.value}",
        )

    before = decision.model_dump(by_alias=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    decision.verdict = Verdict.AUTO_PROMOTED
    decision.decided_by = DecidedBy(userId=current_user.id)
    decision.reason = f"Human approved by {current_user.display_name}: verified dry-run evidence"
    decision.decided_at = now_iso
    store.update_decision(decision)

    # Trigger promotion
    promo_id = f"prom-{uuid.uuid4().hex[:6]}"
    promo = Promotion(
        id=promo_id,
        decisionId=decision.id,
        appliedAt=now_iso,
        status=PromotionStatus.APPLIED,
    )
    store.add_promotion(promo)

    # Update associated incident
    proposal = store.get_proposal(decision.proposal_id)
    if proposal:
        incident = store.get_incident(proposal.incident_id)
        if incident:
            incident.status = IncidentStatus.PROMOTED
            store.update_incident(incident)

    # Log audit
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.DECISION,
            entityId=decision.id,
            actor={"userId": current_user.id},
            action="decision.human_approved",
            before=before,
            after=decision.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("decision.made", decision.model_dump(by_alias=True))
    await event_bus.publish("promotion.applied", promo.model_dump(by_alias=True))

    return decision


@router.post("/{decision_id}/reject", response_model=Decision)
async def reject_decision(
    decision_id: str,
    req: RejectRequest,
    current_user: User = Depends(require_role(UserRole.APPROVER, UserRole.ADMIN)),
) -> Decision:
    """Human rejects an escalated decision with a mandatory reason."""
    decision = store.get_decision(decision_id)
    if not decision:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Decision {decision_id} not found",
        )

    before = decision.model_dump(by_alias=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    decision.verdict = Verdict.REJECTED
    decision.decided_by = DecidedBy(userId=current_user.id)
    decision.reason = f"Rejected by {current_user.display_name}: {req.reason}"
    decision.decided_at = now_iso
    store.update_decision(decision)

    # Update incident
    proposal = store.get_proposal(decision.proposal_id)
    if proposal:
        incident = store.get_incident(proposal.incident_id)
        if incident:
            incident.status = IncidentStatus.REJECTED
            store.update_incident(incident)

    # Log audit
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.DECISION,
            entityId=decision.id,
            actor={"userId": current_user.id},
            action="decision.human_rejected",
            before=before,
            after=decision.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("decision.made", decision.model_dump(by_alias=True))

    return decision


@router.post("/{decision_id}/override", response_model=Decision)
async def override_decision(
    decision_id: str,
    req: OverrideRequest,
    current_user: User = Depends(require_role(UserRole.ADMIN)),
) -> Decision:
    """Admin manual override in either direction, always logged with elevated audit severity."""
    decision = store.get_decision(decision_id)
    if not decision:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Decision {decision_id} not found",
        )

    before = decision.model_dump(by_alias=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    decision.verdict = req.verdict
    decision.decided_by = DecidedBy(userId=current_user.id)
    decision.reason = f"ADMIN OVERRIDE: {req.reason}"
    decision.decided_at = now_iso
    store.update_decision(decision)

    # Update incident & handle promotion if auto_promoted
    proposal = store.get_proposal(decision.proposal_id)
    if proposal:
        incident = store.get_incident(proposal.incident_id)
        if incident:
            if req.verdict == Verdict.AUTO_PROMOTED:
                incident.status = IncidentStatus.PROMOTED
                promo_id = f"prom-{uuid.uuid4().hex[:6]}"
                promo = Promotion(
                    id=promo_id,
                    decisionId=decision.id,
                    appliedAt=now_iso,
                    status=PromotionStatus.APPLIED,
                )
                store.add_promotion(promo)
                await event_bus.publish("promotion.applied", promo.model_dump(by_alias=True))
            else:
                incident.status = IncidentStatus.REJECTED
            store.update_incident(incident)

    # High-severity audit entry
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.DECISION,
            entityId=decision.id,
            actor={"userId": current_user.id},
            action="decision.admin_override",
            before=before,
            after=decision.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("decision.made", decision.model_dump(by_alias=True))

    return decision
