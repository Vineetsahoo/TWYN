"""Decisions and human-in-the-loop approval — PRD §7.5.

Approving (or overriding to promoted) never writes a promotion here: it records the human
decision and hands it to the Promotion Service, which checks it, locks the deployment and
audits before production changes. If the service refuses, the decision is put back.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from app.api.deps import get_current_user, require_role, visible_decision, visible_proposal_ids
from app.api.errors import http_error
from app.core.events import event_bus
from app.db.base import AuditWriteError
from app.db.store import store
from app.models.audit import AuditEntityType
from app.models.auth import User, UserRole
from app.models.decision import DecidedBy, Decision, Verdict
from app.models.incident import IncidentStatus
from app.services import promotion as promotion_service
from app.services.audit import now_iso, try_write_audit, write_audit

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
    verdict: Optional[str] = Query(
        None, description="Filter by verdict: auto_promoted, escalated, rejected"
    ),
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
    current_user: User = Depends(get_current_user),
) -> PaginatedDecisions:
    items, total = store.list_decisions(
        verdict=verdict,
        page=page,
        page_size=pageSize,
        proposal_ids=visible_proposal_ids(current_user),
    )
    return PaginatedDecisions(items=items, total=total, page=page, pageSize=pageSize)


@router.get("/{decision_id}", response_model=Decision)
async def get_decision(
    decision_id: str,
    current_user: User = Depends(get_current_user),
) -> Decision:
    return visible_decision(current_user, decision_id)


def _set_incident(decision: Decision, status_: IncidentStatus) -> None:
    proposal = store.get_proposal(decision.proposal_id)
    incident = store.get_incident(proposal.incident_id) if proposal else None
    if incident:
        incident.status = status_
        store.update_incident(incident)


async def _decide(
    decision: Decision, verdict: Verdict, reason: str, action: str, user: User
) -> Decision:
    """Record a human decision (audit first) and, if it promotes, promote through the service."""
    before = decision.model_dump(by_alias=True)
    updated = decision.model_copy(
        update={
            "verdict": verdict,
            "decided_by": DecidedBy(userId=user.id),
            "reason": reason,
            "decided_at": now_iso(),
        }
    )
    try:
        write_audit(
            AuditEntityType.DECISION,
            decision.id,
            action,
            user,
            before=before,
            after=updated.model_dump(by_alias=True),
        )
    except AuditWriteError as e:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, f"Audit log unavailable: {e}")
    store.update_decision(updated)

    if verdict == Verdict.AUTO_PROMOTED:
        try:
            await promotion_service.promote(updated.id, actor=user)
        except promotion_service.PromotionRefused as e:
            store.update_decision(decision)  # put the escalation back
            try_write_audit(
                AuditEntityType.DECISION,
                decision.id,
                f"{action}_reverted",
                user,
                after={"reason": e.detail},
            )
            raise http_error(e)
    else:
        _set_incident(updated, IncidentStatus.REJECTED)

    await event_bus.publish("decision.made", updated.model_dump(by_alias=True))
    return updated


@router.post("/{decision_id}/approve", response_model=Decision)
async def approve_decision(
    decision_id: str,
    current_user: User = Depends(require_role(UserRole.APPROVER, UserRole.ADMIN)),
) -> Decision:
    """Human approves an escalated decision (Role: approver or admin)."""
    decision = visible_decision(current_user, decision_id)
    if decision.verdict != Verdict.ESCALATED:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Cannot approve decision with verdict: {decision.verdict.value}",
        )
    return await _decide(
        decision,
        Verdict.AUTO_PROMOTED,
        f"Human approved by {current_user.display_name}: verified dry-run evidence",
        "decision.human_approved",
        current_user,
    )


@router.post("/{decision_id}/reject", response_model=Decision)
async def reject_decision(
    decision_id: str,
    req: RejectRequest,
    current_user: User = Depends(require_role(UserRole.APPROVER, UserRole.ADMIN)),
) -> Decision:
    """Human rejects an escalated decision with a mandatory reason."""
    decision = visible_decision(current_user, decision_id)
    if decision.verdict != Verdict.ESCALATED:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Cannot reject decision with verdict: {decision.verdict.value}",
        )
    return await _decide(
        decision,
        Verdict.REJECTED,
        f"Rejected by {current_user.display_name}: {req.reason}",
        "decision.human_rejected",
        current_user,
    )


@router.post("/{decision_id}/override", response_model=Decision)
async def override_decision(
    decision_id: str,
    req: OverrideRequest,
    current_user: User = Depends(require_role(UserRole.ADMIN)),
) -> Decision:
    """Admin manual override in either direction, always audited."""
    if req.verdict == Verdict.ESCALATED:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Override to promoted or rejected")
    decision = visible_decision(current_user, decision_id)
    return await _decide(
        decision,
        req.verdict,
        f"ADMIN OVERRIDE: {req.reason}",
        "decision.admin_override",
        current_user,
    )
