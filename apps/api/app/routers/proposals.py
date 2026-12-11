"""Fix proposals and dry-run execution endpoints — PRD §7.3."""

from __future__ import annotations

from datetime import datetime, timezone
import uuid

from fastapi import APIRouter, Depends, HTTPException, status

from app.middleware.auth import get_current_user
from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User
from app.models.decision import Decision, Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.incident import IncidentStatus
from app.models.promotion import Promotion, PromotionStatus
from app.models.proposal import FixProposal
from app.services.decision_gate import make_decision
from app.services.event_bus import event_bus
from app.store import store

router = APIRouter(tags=["proposals"])


@router.get("/incidents/{incident_id}/proposals", response_model=list[FixProposal])
async def list_proposals_for_incident(
    incident_id: str,
    current_user: User = Depends(get_current_user),
) -> list[FixProposal]:
    """Retrieve proposals generated for a specific incident."""
    return store.list_proposals_for_incident(incident_id)


@router.get("/proposals/{proposal_id}", response_model=FixProposal)
async def get_proposal(
    proposal_id: str,
    current_user: User = Depends(get_current_user),
) -> FixProposal:
    """Retrieve a proposal by ID."""
    proposal = store.get_proposal(proposal_id)
    if not proposal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Proposal {proposal_id} not found",
        )
    return proposal


@router.post("/proposals/{proposal_id}/dry-run", response_model=DryRunResult)
async def trigger_dry_run(
    proposal_id: str,
    current_user: User = Depends(get_current_user),
) -> DryRunResult:
    """Trigger or re-trigger a dry-run of a fix proposal in the digital twin."""
    proposal = store.get_proposal(proposal_id)
    if not proposal:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Proposal {proposal_id} not found",
        )

    incident = store.get_incident(proposal.incident_id)
    now_iso = datetime.now(timezone.utc).isoformat()

    # Mark incident as dry_running
    if incident:
        incident.status = IncidentStatus.DRY_RUNNING
        store.update_incident(incident)
        await event_bus.publish(
            "incident.updated",
            {"incidentId": incident.id, "status": incident.status.value},
        )

    # Get current TFS
    latest_tfs_snap = store.get_latest_tfs()
    current_tfs = latest_tfs_snap.tfs if latest_tfs_snap else 0.85

    # Determine simulated outcome based on twinnable flag and action payload
    if not proposal.twinnable:
        outcome = DryRunOutcome.INCONCLUSIVE
        health_delta = {}
    else:
        outcome = DryRunOutcome.CONFIRMED_FIX
        health_delta = {
            "error_rate": -0.15,
            "latency_p99_ms": -320.0,
            "cpu_utilization": -0.25,
            "restart_count": 0.0,
        }

    dry_run_id = f"dr-{uuid.uuid4().hex[:6]}"
    dry_run = DryRunResult(
        id=dry_run_id,
        proposalId=proposal.id,
        startedAt=now_iso,
        completedAt=now_iso,
        outcome=outcome,
        healthDelta=health_delta,
        tfsAtDecision=current_tfs,
    )
    store.add_dry_run(dry_run)

    # Log dry run audit
    store.add_audit_entry(
        AuditEntry(
            id=f"audit-{uuid.uuid4().hex[:6]}",
            entityType=AuditEntityType.DRY_RUN,
            entityId=dry_run.id,
            actor={"userId": current_user.id},
            action="dry_run.completed",
            after=dry_run.model_dump(by_alias=True),
            timestamp=now_iso,
        )
    )

    # Run Decision Gate
    policy = store.get_policy()
    if policy:
        decision_id = f"dec-{uuid.uuid4().hex[:6]}"
        decision = make_decision(
            decision_id=decision_id,
            proposal=proposal,
            dry_run=dry_run,
            policy=policy,
            current_tfs=current_tfs,
            decided_at=now_iso,
        )
        store.add_decision(decision)

        # Update incident status based on decision verdict
        if incident:
            if decision.verdict == Verdict.AUTO_PROMOTED:
                incident.status = IncidentStatus.PROMOTED
                # Create promotion
                promo_id = f"prom-{uuid.uuid4().hex[:6]}"
                promo = Promotion(
                    id=promo_id,
                    decisionId=decision.id,
                    appliedAt=now_iso,
                    status=PromotionStatus.APPLIED,
                )
                store.add_promotion(promo)
                await event_bus.publish("promotion.applied", promo.model_dump(by_alias=True))
            elif decision.verdict == Verdict.ESCALATED:
                incident.status = IncidentStatus.AWAITING_APPROVAL
                await event_bus.publish(
                    "escalation.created",
                    {"decisionId": decision.id, "incidentId": incident.id},
                )
            elif decision.verdict == Verdict.REJECTED:
                incident.status = IncidentStatus.REJECTED

            store.update_incident(incident)

        # Audit decision
        store.add_audit_entry(
            AuditEntry(
                id=f"audit-{uuid.uuid4().hex[:6]}",
                entityType=AuditEntityType.DECISION,
                entityId=decision.id,
                actor="system",
                action=f"decision.{decision.verdict.value}",
                after=decision.model_dump(by_alias=True),
                timestamp=now_iso,
            )
        )

        await event_bus.publish("decision.made", decision.model_dump(by_alias=True))

    return dry_run


@router.get("/proposals/{proposal_id}/dry-run-result", response_model=DryRunResult)
async def get_dry_run_result(
    proposal_id: str,
    current_user: User = Depends(get_current_user),
) -> DryRunResult:
    """Retrieve the latest dry-run result for a proposal."""
    dry_run = store.get_dry_run_for_proposal(proposal_id)
    if not dry_run:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No dry-run result found for proposal {proposal_id}",
        )
    return dry_run
