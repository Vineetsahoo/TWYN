"""Promotions and rollback endpoints — PRD §7.6."""

from __future__ import annotations

from datetime import datetime, timezone
import uuid

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.api.deps import get_current_user, require_role
from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User, UserRole
from app.models.incident import IncidentStatus
from app.models.promotion import Promotion, PromotionStatus
from app.core.events import event_bus
from app.db.store import store

router = APIRouter(prefix="/promotions", tags=["promotions"])


@router.get("", response_model=list[Promotion])
async def list_promotions(
    decisionId: Optional[str] = Query(None, description="Only promotions for this decision"),
    current_user: User = Depends(get_current_user),
) -> list[Promotion]:
    """List promotions, newest first, optionally for one decision (including its rollbacks)."""
    return store.list_promotions(decision_id=decisionId)


@router.get("/{promotion_id}", response_model=Promotion)
async def get_promotion(
    promotion_id: str,
    current_user: User = Depends(get_current_user),
) -> Promotion:
    """Retrieve promotion details and execution status."""
    promotion = store.get_promotion(promotion_id)
    if not promotion:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Promotion {promotion_id} not found",
        )
    return promotion


@router.post("/{promotion_id}/rollback", response_model=Promotion)
async def rollback_promotion(
    promotion_id: str,
    current_user: User = Depends(require_role(UserRole.ADMIN, UserRole.APPROVER)),
) -> Promotion:
    """Roll back an applied fix; marks original as rolled_back and creates a linked Promotion."""
    original = store.get_promotion(promotion_id)
    if not original:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Promotion {promotion_id} not found",
        )

    if original.status != PromotionStatus.APPLIED:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot roll back promotion with status: {original.status.value}",
        )

    now_iso = datetime.now(timezone.utc).isoformat()

    # Mark original as rolled_back
    original.status = PromotionStatus.ROLLED_BACK
    store.update_promotion(original)

    # Create new linked rollback promotion
    rollback_id = f"prom-rb-{uuid.uuid4().hex[:6]}"
    rollback_promo = Promotion(
        id=rollback_id,
        decisionId=original.decision_id,
        appliedAt=now_iso,
        status=PromotionStatus.APPLIED,
        rollbackOf=original.id,
    )
    store.add_promotion(rollback_promo)

    # Update incident status if possible
    decision = store.get_decision(original.decision_id)
    if decision:
        proposal = store.get_proposal(decision.proposal_id)
        if proposal:
            incident = store.get_incident(proposal.incident_id)
            if incident:
                incident.status = IncidentStatus.FAILED
                store.update_incident(incident)

    # Log audit entry
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.PROMOTION,
            entityId=rollback_promo.id,
            actor={"userId": current_user.id},
            action="promotion.rolled_back",
            after=rollback_promo.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("promotion.applied", rollback_promo.model_dump(by_alias=True))

    return rollback_promo
