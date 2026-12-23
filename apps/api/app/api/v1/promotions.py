"""Promotions and rollback — PRD §7.6. Changes go through the Promotion Service."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query

from app.api.deps import get_current_user, require_role, visible_promotion, visible_proposal_ids
from app.api.errors import http_error
from app.db.store import store
from app.models.auth import User, UserRole
from app.models.promotion import Promotion
from app.services import promotion as promotion_service

router = APIRouter(prefix="/promotions", tags=["promotions"])


@router.get("", response_model=list[Promotion])
async def list_promotions(
    decisionId: Optional[str] = Query(None, description="Only promotions for this decision"),
    current_user: User = Depends(get_current_user),
) -> list[Promotion]:
    """List promotions, newest first, optionally for one decision (including its rollbacks)."""
    items = store.list_promotions(decision_id=decisionId)
    allowed = visible_proposal_ids(current_user)
    if allowed is None:
        return items
    visible_decisions = {
        d.id for d in store.list_decisions(page=1, page_size=10**9, proposal_ids=allowed)[0]
    }
    return [p for p in items if p.decision_id in visible_decisions]


@router.get("/{promotion_id}", response_model=Promotion)
async def get_promotion(
    promotion_id: str,
    current_user: User = Depends(get_current_user),
) -> Promotion:
    return visible_promotion(current_user, promotion_id)


@router.post("/{promotion_id}/rollback", response_model=Promotion)
async def rollback_promotion(
    promotion_id: str,
    current_user: User = Depends(require_role(UserRole.ADMIN, UserRole.APPROVER)),
) -> Promotion:
    """Roll back an applied fix; marks the original rolled_back and adds a linked promotion."""
    visible_promotion(current_user, promotion_id)
    try:
        return await promotion_service.rollback(promotion_id, actor=current_user)
    except promotion_service.PromotionRefused as e:
        raise http_error(e)
