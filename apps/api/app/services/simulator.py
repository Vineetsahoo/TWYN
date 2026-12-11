"""Background incident lifecycle simulator for live demonstrations.

Progresses active incidents through the diagnosis → proposal → dry-run → decision
pipeline and emits periodic Twin Fidelity updates over the WebSocket event bus.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
import random
import uuid

from app.models.audit import AuditEntry, AuditEntityType
from app.models.decision import Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.incident import (
    Diagnosis,
    Incident,
    IncidentStatus,
    ReasoningStep,
    Severity,
    TriggerSource,
)
from app.models.promotion import Promotion, PromotionStatus
from app.models.proposal import ActionType, FixProposal
from app.models.twin import TwinFidelitySnapshot
from app.services.decision_gate import make_decision
from app.services.event_bus import event_bus
from app.services.trust_scorer import compute_tfs
from app.store import store

logger = logging.getLogger(__name__)


class LifecycleSimulator:
    def __init__(self) -> None:
        self._running = False
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run_loop())
        logger.info("Twyn Lifecycle Simulator started.")

    def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            self._task = None
        logger.info("Twyn Lifecycle Simulator stopped.")

    async def _run_loop(self) -> None:
        # Initial wait before starting periodic simulation activities
        await asyncio.sleep(5)
        iteration = 0

        while self._running:
            try:
                iteration += 1
                now_iso = datetime.now(timezone.utc).isoformat()

                # 1. Periodically update live Twin Fidelity Score with realistic micro-jitter
                if iteration % 2 == 0:
                    await self._simulate_tfs_jitter(now_iso)

                # 2. Advance any diagnosing incident
                await self._advance_diagnosing_incidents(now_iso)

                # Sleep between simulation cycles (15 seconds)
                await asyncio.sleep(15)

            except asyncio.CancelledError:
                break
            except Exception:
                logger.exception("Error in simulation cycle")
                await asyncio.sleep(15)

    async def _simulate_tfs_jitter(self, timestamp: str) -> None:
        """Slightly alter TFS components to demonstrate real-time telemetry updates."""
        policy = store.get_policy()
        if not policy:
            return

        latest = store.get_latest_tfs()
        prev_traffic = latest.traffic_similarity if latest else 0.91
        prev_config = latest.config_parity if latest else 0.95
        prev_stability = latest.twin_stability if latest else 0.88

        # Add minor natural fluctuations
        traffic = round(max(0.70, min(0.99, prev_traffic + random.uniform(-0.02, 0.02))), 3)
        config = round(max(0.80, min(1.0, prev_config + random.uniform(-0.01, 0.01))), 3)
        freshness = round(random.uniform(90.0, 360.0), 1)
        stability = round(max(0.75, min(0.99, prev_stability + random.uniform(-0.02, 0.02))), 3)

        new_tfs = compute_tfs(traffic, config, freshness, stability, policy.weights)

        snapshot = TwinFidelitySnapshot(
            timestamp=timestamp,
            trafficSimilarity=traffic,
            configParity=config,
            dataFreshnessSeconds=freshness,
            twinStability=stability,
            tfs=new_tfs,
        )
        store.add_tfs_snapshot(snapshot)

        await event_bus.publish("twin.tfs_updated", snapshot.model_dump(by_alias=True))

    async def _advance_diagnosing_incidents(self, timestamp: str) -> None:
        """Find an incident in diagnosing or dry_running and progress it."""
        diagnosing = [i for i in store.incidents.values() if i.status == IncidentStatus.DIAGNOSING]
        if diagnosing:
            inc = diagnosing[0]
            # Provide diagnosis and proposal
            step = ReasoningStep(
                step=1,
                action="Correlating metric anomaly with deployment change",
                observation="Increased container memory pressure right after image rollout",
                reasoning="Probable configuration mismatch or memory leak in application worker thread",
                timestamp=timestamp,
            )

            prop_id = f"prop-{uuid.uuid4().hex[:6]}"
            inc.diagnosis = Diagnosis(
                rootCause="Container memory starvation detected following configuration change",
                confidence=0.89,
                reasoningTrace=[step],
                proposalId=prop_id,
            )
            inc.status = IncidentStatus.PROPOSAL_READY
            store.update_incident(inc)

            # Create proposal
            proposal = FixProposal(
                id=prop_id,
                incidentId=inc.id,
                actionType=ActionType.SCALE,
                actionPayload={"deployment": inc.service, "targetReplicas": 4},
                twinnable=True,
                createdAt=timestamp,
            )
            store.add_proposal(proposal)

            await event_bus.publish(
                "diagnosis.step",
                {"incidentId": inc.id, "step": step.model_dump(by_alias=True)},
            )
            await event_bus.publish(
                "incident.updated",
                {"incidentId": inc.id, "status": inc.status.value, "proposalId": prop_id},
            )


# Singleton
simulator = LifecycleSimulator()
