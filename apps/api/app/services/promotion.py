"""The Promotion Service: the only code that changes production.

Every path to production (an automatic promotion after a dry-run, a human approval, an
admin override, a rollback) goes through ``promote`` or ``rollback``. Both:

1. check that a valid decision allows the change (``check_gate``),
2. take the deployment lock, so two fixes never change one deployment at once,
3. write the audit entry *before* touching production, and refuse if it can't be written,
4. then hand the change to the ``ProductionApplier``.

The real applier belongs to the platform track (Person 2). Until it lands, the default
``RecordOnlyApplier`` records the promotion without changing a cluster, as before.
"""

from __future__ import annotations

import logging
import uuid
from typing import Optional, Protocol

from app.core.config import settings
from app.core.events import event_bus
from app.db.base import AuditWriteError
from app.db.store import store
from app.models.audit import AuditEntityType
from app.models.auth import User
from app.models.decision import Decision, Verdict
from app.models.dry_run import DryRunOutcome
from app.models.incident import Incident, IncidentStatus
from app.models.promotion import Promotion, PromotionStatus
from app.models.proposal import FixProposal
from app.services.audit import now_iso, try_write_audit, write_audit
from app.services.decision_gate import make_decision

logger = logging.getLogger(__name__)


class PromotionRefused(Exception):
    """The change was not made. ``status_code`` says why, for the API to pass on."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class ProductionApplier(Protocol):
    async def apply(self, proposal: FixProposal, incident: Optional[Incident]) -> None: ...

    async def rollback(
        self, promotion: Promotion, proposal: FixProposal, incident: Optional[Incident]
    ) -> None: ...


class RecordOnlyApplier:
    """Records promotions without changing a cluster (until the platform track's applier)."""

    async def apply(self, proposal: FixProposal, incident: Optional[Incident]) -> None:
        logger.info("Promotion recorded for %s (record-only applier)", proposal.id)

    async def rollback(self, promotion, proposal, incident) -> None:
        logger.info("Rollback recorded for %s (record-only applier)", promotion.id)


_applier: ProductionApplier = RecordOnlyApplier()


def set_applier(applier: ProductionApplier) -> None:
    global _applier
    _applier = applier


def get_applier() -> ProductionApplier:
    return _applier


# ── Deployment lock ──


def deployment_key(proposal: FixProposal, incident: Optional[Incident]) -> str:
    p = proposal.action_payload or {}
    cluster = incident.cluster if incident else p.get("cluster", "unknown")
    namespace = p.get("namespace", "production")
    deployment = p.get("deployment") or (incident.service if incident else proposal.id)
    return f"deploy:{cluster}/{namespace}/{deployment}"


def fix_owner(proposal: FixProposal) -> str:
    return f"fix:{proposal.id}"


def lock_deployment(proposal: FixProposal, incident: Optional[Incident], owner: str) -> str:
    key = deployment_key(proposal, incident)
    if not store.acquire_lock(key, owner, settings.DEPLOYMENT_LOCK_SECONDS):
        holder = store.get_lock_owner(key) or "another fix"
        raise PromotionRefused(
            409, f"{key.removeprefix('deploy:')} is being changed by {holder}; try again later"
        )
    return key


# ── The gate ──


def check_gate(decision: Decision, proposal: FixProposal) -> None:
    """Raise ``PromotionRefused`` unless ``decision`` allows ``proposal`` into production."""
    if decision.proposal_id != proposal.id:
        raise PromotionRefused(409, "Decision is for a different proposal")
    if decision.verdict != Verdict.AUTO_PROMOTED:
        raise PromotionRefused(409, f"Decision verdict is {decision.verdict.value}, not promoted")

    if isinstance(decision.decided_by, str):
        # The system decided: the evidence must still pass the gate on its own.
        dry_run = store.get_dry_run(decision.dry_run_result_id)
        policy = store.get_policy()
        if not dry_run or dry_run.proposal_id != proposal.id:
            raise PromotionRefused(409, "Decision has no dry-run of this proposal behind it")
        latest = store.get_dry_run_for_proposal(proposal.id)
        if latest and latest.id != dry_run.id:
            raise PromotionRefused(409, "A newer dry-run exists; decide again on its result")
        if dry_run.outcome != DryRunOutcome.CONFIRMED_FIX:
            raise PromotionRefused(409, f"Dry-run outcome is {dry_run.outcome.value}")
        if not policy:
            raise PromotionRefused(503, "No policy loaded")
        recheck = make_decision(
            decision.id, proposal, dry_run, policy, decision.tfs_at_decision, decision.decided_at
        )
        if recheck.verdict != Verdict.AUTO_PROMOTED:
            raise PromotionRefused(409, f"Gate no longer passes: {recheck.reason}")
    # A human decision (approval or admin override) is valid on its own: it is the human gate.

    if any(
        p.status == PromotionStatus.APPLIED and not p.rollback_of
        for p in store.list_promotions(decision_id=decision.id)
    ):
        raise PromotionRefused(409, "This decision has already been promoted")


def _load(decision_id: str) -> tuple[Decision, FixProposal, Optional[Incident]]:
    decision = store.get_decision(decision_id)
    if not decision:
        raise PromotionRefused(404, f"Decision {decision_id} not found")
    proposal = store.get_proposal(decision.proposal_id)
    if not proposal:
        raise PromotionRefused(409, "Decision's proposal no longer exists")
    return decision, proposal, store.get_incident(proposal.incident_id)


async def promote(decision_id: str, actor: Optional[User] = None) -> Promotion:
    """Apply the decision's fix to production, or raise ``PromotionRefused``."""
    decision, proposal, incident = _load(decision_id)
    check_gate(decision, proposal)

    owner = fix_owner(proposal)
    key = lock_deployment(proposal, incident, owner)
    try:
        now = now_iso()
        promo = Promotion(
            id=f"prom-{uuid.uuid4().hex[:8]}",
            decisionId=decision.id,
            appliedAt=now,
            status=PromotionStatus.APPLIED,
        )
        # Audit first: no record, no change.
        try:
            write_audit(
                AuditEntityType.PROMOTION,
                promo.id,
                "promotion.started",
                actor,
                after={**promo.model_dump(by_alias=True), "deployment": key},
                timestamp=now,
            )
        except AuditWriteError as e:
            raise PromotionRefused(503, f"Promotion refused: audit log unavailable ({e})")

        try:
            await get_applier().apply(proposal, incident)
        except Exception as e:
            promo.status = PromotionStatus.FAILED
            store.add_promotion(promo)
            try_write_audit(
                AuditEntityType.PROMOTION,
                promo.id,
                "promotion.failed",
                actor,
                after={**promo.model_dump(by_alias=True), "error": str(e)},
            )
            if incident:
                incident.status = IncidentStatus.FAILED
                store.update_incident(incident)
            raise PromotionRefused(502, f"Applying the fix to production failed: {e}")

        store.add_promotion(promo)
        if incident:
            incident.status = IncidentStatus.PROMOTED
            store.update_incident(incident)
        try_write_audit(
            AuditEntityType.PROMOTION,
            promo.id,
            "promotion.applied",
            actor,
            after=promo.model_dump(by_alias=True),
        )
        await event_bus.publish("promotion.applied", promo.model_dump(by_alias=True))
        return promo
    finally:
        store.release_lock(key, owner)


async def rollback(promotion_id: str, actor: Optional[User] = None) -> Promotion:
    """Undo an applied promotion. Same lock and audit-first rules as ``promote``."""
    original = store.get_promotion(promotion_id)
    if not original:
        raise PromotionRefused(404, f"Promotion {promotion_id} not found")
    if original.status != PromotionStatus.APPLIED:
        raise PromotionRefused(
            400, f"Cannot roll back promotion with status: {original.status.value}"
        )
    decision, proposal, incident = _load(original.decision_id)

    owner = f"rollback:{original.id}"
    key = lock_deployment(proposal, incident, owner)
    try:
        now = now_iso()
        rb = Promotion(
            id=f"prom-rb-{uuid.uuid4().hex[:8]}",
            decisionId=original.decision_id,
            appliedAt=now,
            status=PromotionStatus.APPLIED,
            rollbackOf=original.id,
        )
        try:
            write_audit(
                AuditEntityType.PROMOTION,
                rb.id,
                "promotion.rollback_started",
                actor,
                before=original.model_dump(by_alias=True),
                after=rb.model_dump(by_alias=True),
                timestamp=now,
            )
        except AuditWriteError as e:
            raise PromotionRefused(503, f"Rollback refused: audit log unavailable ({e})")

        try:
            await get_applier().rollback(original, proposal, incident)
        except Exception as e:
            try_write_audit(
                AuditEntityType.PROMOTION,
                rb.id,
                "promotion.rollback_failed",
                actor,
                after={"error": str(e)},
            )
            raise PromotionRefused(502, f"Rolling back in production failed: {e}")

        original.status = PromotionStatus.ROLLED_BACK
        store.update_promotion(original)
        store.add_promotion(rb)
        if incident:
            incident.status = IncidentStatus.FAILED
            store.update_incident(incident)
        try_write_audit(
            AuditEntityType.PROMOTION,
            rb.id,
            "promotion.rolled_back",
            actor,
            after=rb.model_dump(by_alias=True),
        )
        await event_bus.publish("promotion.applied", rb.model_dump(by_alias=True))
        return rb
    finally:
        store.release_lock(key, owner)
