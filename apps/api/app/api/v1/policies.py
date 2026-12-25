"""Policy configuration and versioning endpoints — PRD §7.8."""

from __future__ import annotations

from datetime import datetime, timezone
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator

from app.api.deps import get_current_user, require_role
from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User, UserRole
from app.models.policy import Policy, PolicyVersion, PolicyWeights
from app.core.events import event_bus
from app.db.store import store

router = APIRouter(prefix="/policies", tags=["policies"])


class UpdateThresholdRequest(BaseModel):
    tfsThreshold: float = Field(..., ge=0.0, le=1.0, description="Target minimum TFS for auto-promotion (τ)")
    reason: str = Field("Updated TFS threshold", min_length=3)


class UpdateEscalationRulesRequest(BaseModel):
    escalationSlaMinutes: int = Field(..., ge=1, le=1440, description="SLA window in minutes")
    nonTwinnableActionTypes: list[str] = Field(default_factory=list)
    reason: str = Field("Updated escalation SLA and non-twinnable rules", min_length=3)


class UpdateWeightsRequest(BaseModel):
    weights: PolicyWeights
    reason: str = Field("Updated TFS component weights", min_length=3)

    @field_validator("weights")
    @classmethod
    def add_up_to_one(cls, w: PolicyWeights) -> PolicyWeights:
        """Otherwise a poor twin can still reach a full score."""
        total = w.traffic + w.config_parity + w.data_freshness + w.stability
        if abs(total - 1) > 0.01:  # the dashboard rounds each weight to three decimals
            raise ValueError(f"weights must add up to 1, not {total:.2f}")
        return w


@router.get("", response_model=Policy)
async def get_current_policy(
    current_user: User = Depends(get_current_user),
) -> Policy:
    """Retrieve current active policy settings."""
    policy = store.get_policy()
    if not policy:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No active policy found",
        )
    return policy


@router.put("/tfs-threshold", response_model=Policy)
async def update_tfs_threshold(
    req: UpdateThresholdRequest,
    current_user: User = Depends(require_role(UserRole.ADMIN)),
) -> Policy:
    """Update auto-promotion threshold τ (Admin only, versioned)."""
    current_policy = store.get_policy()
    if not current_policy:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Policy not initialized")

    before = current_policy.model_dump(by_alias=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    new_policy = Policy(
        tfsThreshold=req.tfsThreshold,
        weights=current_policy.weights,
        escalationSlaMinutes=current_policy.escalation_sla_minutes,
        nonTwinnableActionTypes=current_policy.non_twinnable_action_types,
    )

    new_version_num = len(store.get_policy_history()) + 1
    version_record = PolicyVersion(
        version=new_version_num,
        policy=new_policy,
        changedAt=now_iso,
        changedBy=current_user.username,
        changeDescription=f"Threshold changed to {req.tfsThreshold:.2f}: {req.reason}",
    )
    store.set_policy(new_policy, version_record)

    # Log audit
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.POLICY_CHANGE,
            entityId=f"policy-v{new_version_num}",
            actor={"userId": current_user.id},
            action="policy.threshold_updated",
            before=before,
            after=new_policy.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("policy.updated", new_policy.model_dump(by_alias=True))

    return new_policy


@router.put("/escalation-rules", response_model=Policy)
async def update_escalation_rules(
    req: UpdateEscalationRulesRequest,
    current_user: User = Depends(require_role(UserRole.ADMIN)),
) -> Policy:
    """Update escalation SLA and non-twinnable action list (Admin only)."""
    current_policy = store.get_policy()
    if not current_policy:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Policy not initialized")

    before = current_policy.model_dump(by_alias=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    new_policy = Policy(
        tfsThreshold=current_policy.tfs_threshold,
        weights=current_policy.weights,
        escalationSlaMinutes=req.escalationSlaMinutes,
        nonTwinnableActionTypes=req.nonTwinnableActionTypes,
    )

    new_version_num = len(store.get_policy_history()) + 1
    version_record = PolicyVersion(
        version=new_version_num,
        policy=new_policy,
        changedAt=now_iso,
        changedBy=current_user.username,
        changeDescription=f"Escalation rules updated: {req.reason}",
    )
    store.set_policy(new_policy, version_record)

    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.POLICY_CHANGE,
            entityId=f"policy-v{new_version_num}",
            actor={"userId": current_user.id},
            action="policy.escalation_rules_updated",
            before=before,
            after=new_policy.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("policy.updated", new_policy.model_dump(by_alias=True))

    return new_policy


@router.put("/weights", response_model=Policy)
async def update_policy_weights(
    req: UpdateWeightsRequest,
    current_user: User = Depends(require_role(UserRole.ADMIN)),
) -> Policy:
    """Update TFS component weights (Admin only)."""
    current_policy = store.get_policy()
    if not current_policy:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Policy not initialized")

    before = current_policy.model_dump(by_alias=True)
    now_iso = datetime.now(timezone.utc).isoformat()

    new_policy = Policy(
        tfsThreshold=current_policy.tfs_threshold,
        weights=req.weights,
        escalationSlaMinutes=current_policy.escalation_sla_minutes,
        nonTwinnableActionTypes=current_policy.non_twinnable_action_types,
    )

    new_version_num = len(store.get_policy_history()) + 1
    version_record = PolicyVersion(
        version=new_version_num,
        policy=new_policy,
        changedAt=now_iso,
        changedBy=current_user.username,
        changeDescription=f"Weights updated: {req.reason}",
    )
    store.set_policy(new_policy, version_record)

    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.POLICY_CHANGE,
            entityId=f"policy-v{new_version_num}",
            actor={"userId": current_user.id},
            action="policy.weights_updated",
            before=before,
            after=new_policy.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    await event_bus.publish("policy.updated", new_policy.model_dump(by_alias=True))

    return new_policy


@router.get("/history", response_model=list[PolicyVersion])
async def get_policy_history(
    current_user: User = Depends(get_current_user),
) -> list[PolicyVersion]:
    """Retrieve full version history of all policy mutations."""
    return store.get_policy_history()
