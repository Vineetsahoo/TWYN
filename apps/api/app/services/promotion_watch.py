"""Watches production after a fix, and undoes the fix if production doesn't recover.

The twin says a fix should work; this checks that it did. For ``TWYN_PROMOTION_WATCH_SECONDS``
after a promotion it samples the deployment's health in production. Then either:

- production is steadily healthy: the incident is ``resolved``; or
- it isn't: the promotion is rolled back through the Promotion Service, the incident is
  ``failed`` and on-call is paged. A reading that can't be taken counts as unhealthy.

A worker looks for unwatched promotions instead of a timer starting with each one, so a watch
cut off by an API restart is picked up again, by whichever replica gets there first. While it
watches it holds the deployment lock, so no other fix can blur the result.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from datetime import datetime, timezone
from typing import Callable, Optional

from app.core.config import settings
from app.core.events import event_bus
from app.db.store import store
from app.models.audit import AuditEntityType
from app.models.incident import Incident, IncidentStatus
from app.models.promotion import Promotion, PromotionStatus
from app.models.proposal import FixProposal
from app.services import promotion as promotion_service
from app.services.audit import try_write_audit
from app.services.sla_worker import send_page
from app.twin.contracts import HealthSnapshot, ProductionHealth
from app.twin.outcome import HEALTHY_ERROR_RATE, is_healthy

logger = logging.getLogger(__name__)

POLL_SECONDS = 5.0
SAMPLE_TIMEOUT = 20.0
# Claims are refreshed at every poll and outlive one slow sample, so a dead replica's watch is
# free again soon after.
CLAIM_SECONDS = 60.0
# Older promotions are never picked up: production has moved on since.
MAX_AGE_SECONDS = 3600.0
ROLLBACK_TRIES = 3

# Named here so tests can run a two-minute watch on a simulated clock.
_clock, _sleep = time.monotonic, asyncio.sleep

VERIFIED, NOT_RECOVERED = "promotion.verified", "promotion.not_recovered"


def _problem(h: HealthSnapshot, rolled_out: bool, restarted: bool) -> Optional[str]:
    """What is wrong with this reading, or None if it is healthy."""
    if rolled_out and is_healthy(h, int(restarted)):
        return None
    if h.crashing_pods:
        return (
            f"{h.crashing_pods} pod(s) crashing, {h.ready_replicas} of {h.desired_replicas} ready"
        )
    if h.error_rate is not None and h.error_rate > HEALTHY_ERROR_RATE:
        return f"{h.error_rate:.0%} of requests failing"
    if restarted:
        return "pods keep restarting"
    return f"rollout not finished, {h.ready_replicas} of {h.desired_replicas} pods ready"


async def observe(
    health: ProductionHealth, proposal: FixProposal, still_wanted: Callable[[], bool]
) -> Optional[str]:
    """Watch for the whole window. Returns None if production recovered, else what is wrong.

    One odd reading decides nothing: it takes a steady run of good or bad ones, and the window
    is stretched a little to get it. Production that never settles has not recovered.
    """
    window = settings.PROMOTION_WATCH_SECONDS
    steady = min(30.0, window / 4)
    start = since = _clock()  # ``since``: when the current run of good or bad readings began
    was_good: Optional[bool] = None
    restarts: Optional[int] = None
    problem: Optional[str] = None
    last_problem = "health kept changing"
    while still_wanted():
        try:
            h, rolled_out = await asyncio.wait_for(health.sample(proposal), SAMPLE_TIMEOUT)
            problem = _problem(h, rolled_out, restarts is not None and h.restart_count > restarts)
            restarts = h.restart_count
        except Exception as e:
            problem = f"could not measure production ({e or type(e).__name__})"
        last_problem = problem or last_problem
        now = _clock()
        if (problem is None) != was_good:
            since = start if was_good is None else now
            was_good = problem is None
        if now - start >= window:
            if now - since >= steady:
                return problem
            if now - start >= window + 2 * steady:
                return f"production did not settle: {last_problem}"
        await _sleep(POLL_SECONDS)
    return None


class PromotionWatcher:
    def __init__(self, health: ProductionHealth) -> None:
        self.health = health
        self._me = f"watcher-{uuid.uuid4().hex[:8]}"
        self._loop: Optional[asyncio.Task] = None
        self._watches: dict[str, asyncio.Task] = {}
        self._finished: set[str] = set()  # in case the audit entry that records it fails

    # ── The worker ──

    def start(self) -> None:
        if self._loop is None:
            self._loop = asyncio.create_task(self._run())

    async def _run(self) -> None:
        while True:
            try:
                await self.check_once()
            except Exception:
                logger.exception("Looking for promotions to watch failed")
            await _sleep(POLL_SECONDS)

    async def stop(self) -> None:
        """Let go of every watch, so another replica (or the next start) can take it over."""
        tasks = [t for t in (self._loop, *self._watches.values()) if t]
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._loop = None

    async def wait(self) -> None:
        """Wait for the running watches to finish (tests)."""
        while self._watches:
            await asyncio.gather(*self._watches.values(), return_exceptions=True)

    def _unwatched(self) -> list[Promotion]:
        now = datetime.now(timezone.utc)
        recent = [
            p
            for p in store.list_promotions()
            if p.status == PromotionStatus.APPLIED
            and not p.rollback_of
            and p.id not in self._finished
            and p.id not in self._watches
            and (now - datetime.fromisoformat(p.applied_at)).total_seconds() < MAX_AGE_SECONDS
        ]
        if not recent:
            return []
        done = {
            a.entity_id
            for a in store.all_audit_entries("promotion")
            if a.action in (VERIFIED, NOT_RECOVERED)
        }
        return [p for p in recent if p.id not in done]

    async def check_once(self) -> list[str]:
        """Start watching every promotion nobody watches yet. Returns their ids."""
        started = []
        for p in self._unwatched():
            if store.acquire_lock(f"watch:{p.id}", self._me, CLAIM_SECONDS):
                self._watches[p.id] = asyncio.create_task(self._watch(p))
                started.append(p.id)
        return started

    # ── One watch ──

    async def _watch(self, promo: Promotion) -> None:
        claim = f"watch:{promo.id}"
        # The owner ``promotion.rollback`` uses, so a rollback, ours or a human's, can go ahead.
        owner = f"rollback:{promo.id}"
        key = None
        try:
            _, proposal, incident = promotion_service._load(promo.decision_id)
            key = promotion_service.deployment_key(proposal, incident)

            def still_applied() -> bool:
                now = store.get_promotion(promo.id)
                if not now or now.status != PromotionStatus.APPLIED:
                    return False  # someone rolled it back themselves
                store.acquire_lock(claim, self._me, CLAIM_SECONDS)
                store.acquire_lock(key, owner, CLAIM_SECONDS)
                return True

            logger.info("Watching production after %s", promo.id)
            problem = await observe(self.health, proposal, still_applied)
            if not still_applied():
                return
            if problem is None:
                await self._recovered(promo, incident)
            else:
                await self._undo(promo, incident, problem)
            self._finished.add(promo.id)
        except Exception:
            logger.exception("Watching %s failed; it will be tried again", promo.id)
        finally:
            if key:
                store.release_lock(key, owner)
            store.release_lock(claim, self._me)
            self._watches.pop(promo.id, None)

    async def _recovered(self, promo: Promotion, incident: Optional[Incident]) -> None:
        body = {
            "promotionId": promo.id,
            "incidentId": incident.id if incident else None,
            "cluster": incident.cluster if incident else None,
            "watchedSeconds": settings.PROMOTION_WATCH_SECONDS,
        }
        try_write_audit(AuditEntityType.PROMOTION, promo.id, VERIFIED, "system", after=body)
        await self._set_incident(incident, IncidentStatus.RESOLVED)
        await event_bus.publish(VERIFIED, body)

    async def _undo(self, promo: Promotion, incident: Optional[Incident], problem: str) -> None:
        logger.warning("Production did not recover after %s: %s", promo.id, problem)
        error: Optional[str] = None
        for attempt in range(ROLLBACK_TRIES):
            try:
                await promotion_service.rollback(promo.id)
                error = None
                break
            except promotion_service.PromotionRefused as e:
                now = store.get_promotion(promo.id)
                if now and now.status == PromotionStatus.ROLLED_BACK:
                    return  # a human got there first
                error = e.detail
            if attempt < ROLLBACK_TRIES - 1:
                await _sleep(POLL_SECONDS)

        await self._set_incident(incident, IncidentStatus.FAILED)
        where = f"{incident.service} on {incident.cluster}" if incident else promo.id
        did = f"The fix could not be rolled back ({error})" if error else "The fix was rolled back"
        body = {
            "text": f":rotating_light: {where} did not recover after a fix: {problem}. {did}; "
            "it needs a human.",
            "promotionId": promo.id,
            "incidentId": incident.id if incident else None,
            "cluster": incident.cluster if incident else None,
            "service": incident.service if incident else None,
            "reason": problem,
            "rolledBack": error is None,
            "rollbackError": error,
        }
        body["paged"] = await send_page(body)
        try_write_audit(AuditEntityType.PROMOTION, promo.id, NOT_RECOVERED, "system", after=body)
        await event_bus.publish(NOT_RECOVERED, body)

    @staticmethod
    async def _set_incident(incident: Optional[Incident], status: IncidentStatus) -> None:
        now = store.get_incident(incident.id) if incident else None
        if not now:
            return
        now.status = status
        store.update_incident(now)
        await event_bus.publish(
            "incident.updated",
            {"incidentId": now.id, "status": status.value, "cluster": now.cluster},
        )
