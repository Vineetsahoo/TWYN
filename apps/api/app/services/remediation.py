"""Dry-run a proposal in the twin, run the decision gate, and promote if it passes.

A real dry-run takes one to three minutes, so the API starts it as a background job
(``start_dry_run_job``) and returns at once; the result arrives as ``dry_run.completed``
and ``decision.made`` events and through ``GET /proposals/{id}/dry-run-result``.

The deployment lock is taken when the job starts and held until the gate's promotion (if
any) has finished, so no other fix can change the same deployment in between.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Optional

from app.core.events import event_bus
from app.db.store import store
from app.models.audit import AuditEntityType
from app.models.auth import User
from app.models.decision import Decision, Verdict
from app.models.dry_run import DryRunResult
from app.models.incident import Incident, IncidentStatus
from app.models.proposal import FixProposal
from app.services import promotion as promotion_service
from app.services.audit import now_iso, try_write_audit
from app.services.decision_gate import make_decision
from app.twin.provider import get_dry_runner

logger = logging.getLogger(__name__)

_jobs: dict[str, asyncio.Task] = {}


def is_running(proposal_id: str) -> bool:
    t = _jobs.get(proposal_id)
    return bool(t and not t.done())


def _cancelled(incident: Optional[Incident]) -> bool:
    """Whether someone cancelled the incident while its dry-run was running."""
    now = store.get_incident(incident.id) if incident else None
    return bool(now and now.status == IncidentStatus.REJECTED)


async def _set_status(incident: Optional[Incident], status: IncidentStatus) -> None:
    if not incident:
        return
    incident.status = status
    store.update_incident(incident)
    await event_bus.publish(
        "incident.updated",
        {"incidentId": incident.id, "status": status.value, "cluster": incident.cluster},
    )


async def dry_run_and_decide(
    proposal: FixProposal, incident: Optional[Incident], actor: Optional[User], lock_key: str
) -> tuple[DryRunResult, Optional[Decision]]:
    """Run one dry-run and the gate. The caller holds ``lock_key``; this releases it."""
    owner = promotion_service.fix_owner(proposal)
    try:
        latest = store.get_latest_tfs()
        # Never measured means not trusted: the gate escalates instead of promoting.
        current_tfs = latest.tfs if latest else 0.0

        dry_run = await get_dry_runner().run_dry_run(proposal, current_tfs)
        store.add_dry_run(dry_run)
        try_write_audit(
            AuditEntityType.DRY_RUN,
            dry_run.id,
            "dry_run.completed",
            actor,
            after=dry_run.model_dump(by_alias=True),
        )
        await event_bus.publish("dry_run.completed", dry_run.model_dump(by_alias=True))

        if _cancelled(incident):
            logger.info("Incident %s was cancelled during its dry-run", incident.id)
            return dry_run, None

        policy = store.get_policy()
        if not policy:
            await _set_status(incident, IncidentStatus.PROPOSAL_READY)
            return dry_run, None

        decision = make_decision(
            decision_id=f"dec-{uuid.uuid4().hex[:8]}",
            proposal=proposal,
            dry_run=dry_run,
            policy=policy,
            current_tfs=current_tfs,
            decided_at=now_iso(),
        )
        store.add_decision(decision)
        try_write_audit(
            AuditEntityType.DECISION,
            decision.id,
            f"decision.{decision.verdict.value}",
            "system",
            after=decision.model_dump(by_alias=True),
        )
        await event_bus.publish("decision.made", decision.model_dump(by_alias=True))

        if _cancelled(incident):  # again: publishing the events above gave it a chance to change
            logger.info("Incident %s was cancelled; not acting on %s", incident.id, decision.id)
        elif decision.verdict == Verdict.AUTO_PROMOTED:
            try:
                await promotion_service.promote(decision.id, actor=None)
            except promotion_service.PromotionRefused as e:
                logger.warning("Auto-promotion of %s refused: %s", decision.id, e.detail)
                await _set_status(incident, IncidentStatus.FAILED)
        elif decision.verdict == Verdict.ESCALATED:
            await _set_status(incident, IncidentStatus.AWAITING_APPROVAL)
            await event_bus.publish(
                "escalation.created",
                {"decisionId": decision.id, "incidentId": incident.id if incident else None},
            )
        else:
            await _set_status(incident, IncidentStatus.REJECTED)
        return dry_run, decision
    except Exception:
        logger.exception("Dry-run of %s failed", proposal.id)
        if not _cancelled(incident):
            await _set_status(incident, IncidentStatus.FAILED)
        raise
    finally:
        store.release_lock(lock_key, owner)


async def begin(proposal: FixProposal, incident: Optional[Incident], actor: User) -> str:
    """Take the deployment lock and mark the incident as dry-running. Returns the lock key."""
    if is_running(proposal.id):
        raise promotion_service.PromotionRefused(
            409, "A dry-run of this proposal is already running"
        )
    key = promotion_service.lock_deployment(
        proposal, incident, promotion_service.fix_owner(proposal)
    )
    try_write_audit(
        AuditEntityType.DRY_RUN,
        proposal.id,
        "dry_run.started",
        actor,
        after={"proposalId": proposal.id, "deployment": key},
    )
    await _set_status(incident, IncidentStatus.DRY_RUNNING)
    return key


def start_dry_run_job(
    proposal: FixProposal, incident: Optional[Incident], actor: User, lock_key: str
) -> None:
    async def _job() -> None:
        try:
            await dry_run_and_decide(proposal, incident, actor, lock_key)
        except Exception:
            pass  # already logged, incident marked failed
        finally:
            _jobs.pop(proposal.id, None)

    _jobs[proposal.id] = asyncio.create_task(_job())


async def wait_for_jobs() -> None:
    """Wait for every running dry-run job (tests, shutdown)."""
    while _jobs:
        await asyncio.gather(*list(_jobs.values()), return_exceptions=True)


async def recover_abandoned_dry_runs() -> list[str]:
    """Free incidents whose dry-run died with its replica (restart, crash).

    A running dry-run always holds its deployment lock, in whichever replica runs it. An
    incident still marked ``dry_running`` whose dry-run Twyn started, with no job here and
    nobody holding the lock (it expires after ``TWYN_DEPLOYMENT_LOCK_SECONDS``), was
    abandoned: it goes back to ``proposal_ready`` so someone can run it again.
    """
    started = {a.entity_id for a in store.all_audit_entries("dry_run") if a.action == "dry_run.started"}
    freed: list[str] = []
    for incident in store.all_incidents():
        if incident.status != IncidentStatus.DRY_RUNNING:
            continue
        proposals = store.list_proposals_for_incident(incident.id)
        if not proposals:
            continue
        proposal = max(proposals, key=lambda p: p.created_at)
        if proposal.id not in started or is_running(proposal.id):
            continue
        if store.get_lock_owner(promotion_service.deployment_key(proposal, incident)):
            continue
        try_write_audit(AuditEntityType.DRY_RUN, proposal.id, "dry_run.abandoned", "system",
                        after={"incidentId": incident.id,
                               "reason": "the API stopped before the dry-run finished"})
        await _set_status(incident, IncidentStatus.PROPOSAL_READY)
        freed.append(incident.id)
    if freed:
        logger.warning("Freed incidents with abandoned dry-runs: %s", ", ".join(freed))
    return freed
