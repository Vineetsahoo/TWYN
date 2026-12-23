"""Seed data generator — populates the store with realistic demo data.

Creates ~10 incidents across various statuses and severities, with linked
proposals, dry-run results, decisions, promotions, TFS history, audit entries,
and demo users.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User, UserRole
from app.models.decision import Decision, Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.incident import (
    Diagnosis,
    Incident,
    IncidentStatus,
    ReasoningStep,
    Severity,
    TriggerSource,
)
from app.models.policy import Policy, PolicyVersion, PolicyWeights
from app.models.promotion import Promotion, PromotionStatus
from app.models.proposal import ActionType, FixProposal
from app.models.twin import TwinFidelitySnapshot
from app.core.config import settings
from app.core.security import hash_password
from app.db.store import store

logger = logging.getLogger(__name__)


def _ts(minutes_ago: int) -> str:
    """Generate ISO 8601 timestamp N minutes ago."""
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat()


def seed_all() -> None:
    """Replace everything in the store with the demo data (tests and local demos only)."""
    if settings.ENV == "production":
        raise RuntimeError("Refusing to reset the store when TWYN_ENV=production")
    logger.info("Seeding demo data...")
    store.reset()

    _seed_users()
    _seed_policy()
    _seed_tfs_history()
    _seed_incidents()
    _seed_audit_entries()

    logger.info("Seeded: %s", store.counts())


def _seed_users() -> None:
    users = [
        User(
            id="user-admin-1",
            username="admin",
            displayName="Alex Chen (Admin)",
            role=UserRole.ADMIN,
            clusters=["prod-eu-1", "prod-us-1"],
        ),
        User(
            id="user-approver-1",
            username="approver",
            displayName="Jordan Rivera (On-Call)",
            role=UserRole.APPROVER,
            clusters=["prod-eu-1"],
        ),
        User(
            id="user-viewer-1",
            username="viewer",
            displayName="Sam Patel (Security)",
            role=UserRole.VIEWER,
            clusters=["prod-eu-1", "prod-us-1"],
        ),
    ]
    password_hash = hash_password(settings.DEMO_PASSWORD)
    for u in users:
        store.add_user(u, password_hash)


def seed_if_empty() -> bool:
    """Seed the demo data once, into an empty store. Returns True if it seeded."""
    if not settings.SEED_DEMO:
        return False
    if store.count_users() > 0:
        logger.info("Store already has data; not seeding.")
        return False
    if settings.ENV == "production":
        raise RuntimeError("TWYN_SEED_DEMO must be off when TWYN_ENV=production")
    seed_all()
    return True


def _seed_policy() -> None:
    policy = Policy(
        tfsThreshold=0.80,
        weights=PolicyWeights(
            traffic=0.30,
            configParity=0.30,
            dataFreshness=0.20,
            stability=0.20,
        ),
        escalationSlaMinutes=15,
        nonTwinnableActionTypes=["custom_script"],
    )
    version = PolicyVersion(
        version=1,
        policy=policy,
        changedAt=_ts(1440),
        changedBy="admin",
        changeDescription="Initial policy configuration",
    )
    store.set_policy(policy, version)


def _seed_tfs_history() -> None:
    """Generate 48 hours of TFS history at 30-minute intervals."""
    for i in range(96, 0, -1):
        minutes_ago = i * 30
        # Simulate realistic drift over time
        base_traffic = 0.88 + (0.08 * ((i % 12) / 12))
        base_config = 0.95 - (0.03 * ((i % 24) / 24))
        freshness = 120 + (i * 3)
        stability = 0.82 + (0.1 * ((i % 8) / 8))

        from app.services.trust_scorer import compute_tfs

        policy = store.get_policy()
        tfs = compute_tfs(
            base_traffic, base_config, freshness, stability, policy.weights
        ) if policy else 0.85

        snapshot = TwinFidelitySnapshot(
            timestamp=_ts(minutes_ago),
            trafficSimilarity=round(base_traffic, 3),
            configParity=round(base_config, 3),
            dataFreshnessSeconds=freshness,
            twinStability=round(stability, 3),
            tfs=tfs,
        )
        store.add_tfs_snapshot(snapshot)


def _seed_incidents() -> None:
    """Create incidents across the full lifecycle spectrum."""

    # ── 1. RESOLVED: Successful auto-promotion (crash loop fixed) ──
    inc1 = Incident(
        id="inc-001",
        createdAt=_ts(180),
        severity=Severity.P2,
        status=IncidentStatus.RESOLVED,
        service="payment-service",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:payment-oom-2026-09-10", "metric:container_restarts"],
        diagnosis=Diagnosis(
            rootCause="OOMKilled: payment-service container exceeding 512Mi memory limit due to connection pool leak",
            confidence=0.92,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Queried pod events and status",
                    observation="Pod payment-service-7d4b8c6f9-x2k1p in CrashLoopBackOff, 8 restarts in 30 minutes",
                    reasoning="High restart count with OOMKilled exit code indicates memory pressure",
                    timestamp=_ts(178),
                ),
                ReasoningStep(
                    step=2,
                    action="Analyzed memory metrics from Prometheus",
                    observation="Memory usage ramp from 280Mi to 512Mi over 15 minutes, correlates with connection pool growth",
                    reasoning="Connection pool is not releasing connections, likely a leak introduced in recent deploy",
                    timestamp=_ts(176),
                ),
                ReasoningStep(
                    step=3,
                    action="Checked recent deployment history",
                    observation="Deploy v2.14.3 rolled out 2 hours ago, changed database connection handling",
                    reasoning="Root cause is likely the connection pool change in v2.14.3; rollback should resolve",
                    timestamp=_ts(175),
                ),
            ],
            proposalId="prop-001",
        ),
    )
    store.add_incident(inc1)

    prop1 = FixProposal(
        id="prop-001",
        incidentId="inc-001",
        actionType=ActionType.ROLLBACK_DEPLOYMENT,
        actionPayload={
            "deployment": "payment-service",
            "namespace": "production",
            "targetRevision": "v2.14.2",
            "currentRevision": "v2.14.3",
        },
        twinnable=True,
        createdAt=_ts(174),
    )
    store.add_proposal(prop1)

    dr1 = DryRunResult(
        id="dr-001",
        proposalId="prop-001",
        startedAt=_ts(173),
        completedAt=_ts(170),
        outcome=DryRunOutcome.CONFIRMED_FIX,
        healthDelta={
            "memory_usage_mb": -230.0,
            "restart_count": -8.0,
            "p99_latency_ms": -45.0,
            "error_rate": -0.12,
        },
        tfsAtDecision=0.87,
    )
    store.add_dry_run(dr1)

    dec1 = Decision(
        id="dec-001",
        proposalId="prop-001",
        dryRunResultId="dr-001",
        verdict=Verdict.AUTO_PROMOTED,
        tfsAtDecision=0.87,
        thresholdAtDecision=0.80,
        reason="TFS 0.87 ≥ threshold 0.80 and dry-run confirmed fix",
        decidedAt=_ts(170),
        decidedBy="system",
    )
    store.add_decision(dec1)

    prom1 = Promotion(
        id="prom-001",
        decisionId="dec-001",
        appliedAt=_ts(169),
        status=PromotionStatus.APPLIED,
    )
    store.add_promotion(prom1)

    # ── 2. AWAITING_APPROVAL: Escalated (TFS too low) ──
    inc2 = Incident(
        id="inc-002",
        createdAt=_ts(45),
        severity=Severity.P1,
        status=IncidentStatus.AWAITING_APPROVAL,
        service="order-gateway",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:order-latency-spike", "metric:http_request_duration"],
        diagnosis=Diagnosis(
            rootCause="Latency regression: order-gateway p99 latency spiked to 4.2s after config change to upstream connection timeout",
            confidence=0.78,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Queried HTTP latency metrics",
                    observation="p99 latency jumped from 200ms to 4200ms at 15:30 UTC",
                    reasoning="Sudden spike indicates a configuration or deployment change",
                    timestamp=_ts(43),
                ),
                ReasoningStep(
                    step=2,
                    action="Checked ConfigMap changes",
                    observation="upstream_timeout changed from 500ms to 5000ms in configmap/order-gateway-config",
                    reasoning="Excessive timeout causes request queuing under load",
                    timestamp=_ts(41),
                ),
            ],
            proposalId="prop-002",
        ),
    )
    store.add_incident(inc2)

    prop2 = FixProposal(
        id="prop-002",
        incidentId="inc-002",
        actionType=ActionType.PATCH_CONFIG,
        actionPayload={
            "configMap": "order-gateway-config",
            "namespace": "production",
            "patch": {"upstream_timeout": "500ms"},
            "currentValue": {"upstream_timeout": "5000ms"},
        },
        twinnable=True,
        createdAt=_ts(40),
    )
    store.add_proposal(prop2)

    dr2 = DryRunResult(
        id="dr-002",
        proposalId="prop-002",
        startedAt=_ts(39),
        completedAt=_ts(35),
        outcome=DryRunOutcome.CONFIRMED_FIX,
        healthDelta={
            "p99_latency_ms": -3800.0,
            "error_rate": -0.05,
            "throughput_rps": 150.0,
        },
        tfsAtDecision=0.72,
    )
    store.add_dry_run(dr2)

    dec2 = Decision(
        id="dec-002",
        proposalId="prop-002",
        dryRunResultId="dr-002",
        verdict=Verdict.ESCALATED,
        tfsAtDecision=0.72,
        thresholdAtDecision=0.80,
        reason="TFS 0.72 below threshold 0.80",
        decidedAt=_ts(35),
        decidedBy="system",
    )
    store.add_decision(dec2)

    # ── 3. DRY_RUNNING: Currently being verified ──
    inc3 = Incident(
        id="inc-003",
        createdAt=_ts(15),
        severity=Severity.P2,
        status=IncidentStatus.DRY_RUNNING,
        service="user-auth-service",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:auth-crash-loop", "metric:pod_restarts"],
        diagnosis=Diagnosis(
            rootCause="CrashLoopBackOff: user-auth-service failing TLS certificate validation after cert rotation",
            confidence=0.85,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Inspected pod logs",
                    observation="TLS handshake failure: certificate has expired",
                    reasoning="Recent cert rotation may have deployed wrong cert bundle",
                    timestamp=_ts(13),
                ),
            ],
            proposalId="prop-003",
        ),
    )
    store.add_incident(inc3)

    prop3 = FixProposal(
        id="prop-003",
        incidentId="inc-003",
        actionType=ActionType.RESTART_POD,
        actionPayload={
            "deployment": "user-auth-service",
            "namespace": "production",
            "reason": "Force cert bundle reload",
        },
        twinnable=True,
        createdAt=_ts(12),
    )
    store.add_proposal(prop3)

    # ── 4. DIAGNOSING: Agent still investigating ──
    inc4 = Incident(
        id="inc-004",
        createdAt=_ts(5),
        severity=Severity.P3,
        status=IncidentStatus.DIAGNOSING,
        service="notification-worker",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:notification-backlog", "metric:queue_depth"],
    )
    store.add_incident(inc4)

    # ── 5. PROMOTED: Scale-up that was auto-promoted ──
    inc5 = Incident(
        id="inc-005",
        createdAt=_ts(360),
        severity=Severity.P3,
        status=IncidentStatus.PROMOTED,
        service="search-indexer",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["metric:cpu_utilization"],
        diagnosis=Diagnosis(
            rootCause="CPU saturation: search-indexer at 95% CPU, causing query timeouts",
            confidence=0.95,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Checked resource utilization",
                    observation="CPU at 95%, 3 replicas, all maxed",
                    reasoning="Horizontal scaling needed to handle current indexing load",
                    timestamp=_ts(358),
                ),
            ],
            proposalId="prop-005",
        ),
    )
    store.add_incident(inc5)

    prop5 = FixProposal(
        id="prop-005",
        incidentId="inc-005",
        actionType=ActionType.SCALE,
        actionPayload={
            "deployment": "search-indexer",
            "namespace": "production",
            "currentReplicas": 3,
            "targetReplicas": 6,
        },
        twinnable=True,
        createdAt=_ts(356),
    )
    store.add_proposal(prop5)

    dr5 = DryRunResult(
        id="dr-005",
        proposalId="prop-005",
        startedAt=_ts(355),
        completedAt=_ts(350),
        outcome=DryRunOutcome.CONFIRMED_FIX,
        healthDelta={"cpu_utilization": -0.45, "query_timeout_rate": -0.08},
        tfsAtDecision=0.91,
    )
    store.add_dry_run(dr5)

    dec5 = Decision(
        id="dec-005",
        proposalId="prop-005",
        dryRunResultId="dr-005",
        verdict=Verdict.AUTO_PROMOTED,
        tfsAtDecision=0.91,
        thresholdAtDecision=0.80,
        reason="TFS 0.91 ≥ threshold 0.80 and dry-run confirmed fix",
        decidedAt=_ts(350),
        decidedBy="system",
    )
    store.add_decision(dec5)

    prom5 = Promotion(
        id="prom-005",
        decisionId="dec-005",
        appliedAt=_ts(349),
        status=PromotionStatus.APPLIED,
    )
    store.add_promotion(prom5)

    # ── 6. REJECTED: Human rejected an escalated decision ──
    inc6 = Incident(
        id="inc-006",
        createdAt=_ts(500),
        severity=Severity.P2,
        status=IncidentStatus.REJECTED,
        service="billing-service",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:billing-errors"],
        diagnosis=Diagnosis(
            rootCause="Billing calculation errors after schema migration",
            confidence=0.65,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Analyzed error logs",
                    observation="TypeError in billing calculation path after DB migration",
                    reasoning="Schema change may have altered column types",
                    timestamp=_ts(498),
                ),
            ],
            proposalId="prop-006",
        ),
    )
    store.add_incident(inc6)

    prop6 = FixProposal(
        id="prop-006",
        incidentId="inc-006",
        actionType=ActionType.ROLLBACK_DEPLOYMENT,
        actionPayload={
            "deployment": "billing-service",
            "namespace": "production",
            "targetRevision": "v3.1.0",
            "currentRevision": "v3.2.0",
        },
        twinnable=True,
        createdAt=_ts(496),
    )
    store.add_proposal(prop6)

    dr6 = DryRunResult(
        id="dr-006",
        proposalId="prop-006",
        startedAt=_ts(495),
        completedAt=_ts(490),
        outcome=DryRunOutcome.NO_EFFECT,
        healthDelta={"error_rate": 0.0, "billing_success_rate": 0.0},
        tfsAtDecision=0.83,
    )
    store.add_dry_run(dr6)

    dec6 = Decision(
        id="dec-006",
        proposalId="prop-006",
        dryRunResultId="dr-006",
        verdict=Verdict.REJECTED,
        tfsAtDecision=0.83,
        thresholdAtDecision=0.80,
        reason="Dry-run outcome: no_effect — rollback does not fix schema issue",
        decidedAt=_ts(488),
        decidedBy={"userId": "user-approver-1"},
    )
    store.add_decision(dec6)

    # ── 7. AWAITING_APPROVAL: Non-twinnable action (custom script) ──
    inc7 = Incident(
        id="inc-007",
        createdAt=_ts(30),
        severity=Severity.P2,
        status=IncidentStatus.AWAITING_APPROVAL,
        service="email-dispatcher",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:email-queue-stuck"],
        diagnosis=Diagnosis(
            rootCause="Email dispatch queue deadlocked; requires manual queue flush script",
            confidence=0.88,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Checked queue metrics",
                    observation="Queue depth growing but no messages being processed for 20 minutes",
                    reasoning="Consumer threads appear deadlocked; custom flush script needed",
                    timestamp=_ts(28),
                ),
            ],
            proposalId="prop-007",
        ),
    )
    store.add_incident(inc7)

    prop7 = FixProposal(
        id="prop-007",
        incidentId="inc-007",
        actionType=ActionType.CUSTOM_SCRIPT,
        actionPayload={
            "script": "flush-email-queue.sh",
            "args": ["--force", "--namespace=production"],
        },
        twinnable=False,  # Non-twinnable
        createdAt=_ts(27),
    )
    store.add_proposal(prop7)

    dec7 = Decision(
        id="dec-007",
        proposalId="prop-007",
        dryRunResultId="dr-007-placeholder",
        verdict=Verdict.ESCALATED,
        tfsAtDecision=0.0,
        thresholdAtDecision=0.80,
        reason="Action type is non-twinnable; requires human approval",
        decidedAt=_ts(27),
        decidedBy="system",
    )
    store.add_decision(dec7)

    # ── 8. FAILED: Promotion failed and was rolled back ──
    inc8 = Incident(
        id="inc-008",
        createdAt=_ts(720),
        severity=Severity.P1,
        status=IncidentStatus.FAILED,
        service="api-gateway",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.ALERT,
        rawTelemetryRefs=["log:gateway-5xx-spike", "metric:error_rate"],
        diagnosis=Diagnosis(
            rootCause="API gateway 5xx rate spike due to upstream service discovery failure",
            confidence=0.80,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Checked error rates",
                    observation="5xx rate at 23%, all routed to inventory-service which is unresolvable",
                    reasoning="Service discovery DNS cache may be stale; restart should refresh",
                    timestamp=_ts(718),
                ),
            ],
            proposalId="prop-008",
        ),
    )
    store.add_incident(inc8)

    prop8 = FixProposal(
        id="prop-008",
        incidentId="inc-008",
        actionType=ActionType.RESTART_POD,
        actionPayload={"deployment": "api-gateway", "namespace": "production"},
        twinnable=True,
        createdAt=_ts(716),
    )
    store.add_proposal(prop8)

    dr8 = DryRunResult(
        id="dr-008",
        proposalId="prop-008",
        startedAt=_ts(715),
        completedAt=_ts(710),
        outcome=DryRunOutcome.CONFIRMED_FIX,
        healthDelta={"error_rate_5xx": -0.20, "dns_resolution_success": 1.0},
        tfsAtDecision=0.85,
    )
    store.add_dry_run(dr8)

    dec8 = Decision(
        id="dec-008",
        proposalId="prop-008",
        dryRunResultId="dr-008",
        verdict=Verdict.AUTO_PROMOTED,
        tfsAtDecision=0.85,
        thresholdAtDecision=0.80,
        reason="TFS 0.85 ≥ threshold 0.80 and dry-run confirmed fix",
        decidedAt=_ts(710),
        decidedBy="system",
    )
    store.add_decision(dec8)

    prom8 = Promotion(
        id="prom-008",
        decisionId="dec-008",
        appliedAt=_ts(709),
        status=PromotionStatus.ROLLED_BACK,
    )
    store.add_promotion(prom8)

    # ── 9. PROPOSAL_READY: Waiting for dry-run trigger ──
    inc9 = Incident(
        id="inc-009",
        createdAt=_ts(10),
        severity=Severity.P4,
        status=IncidentStatus.PROPOSAL_READY,
        service="analytics-collector",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.MANUAL,
        rawTelemetryRefs=["metric:disk_usage"],
        diagnosis=Diagnosis(
            rootCause="Disk usage at 88% on analytics-collector persistent volume",
            confidence=0.97,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Checked disk metrics",
                    observation="PV usage at 88%, growing at ~2% per hour",
                    reasoning="Need to scale PV or clean up old data",
                    timestamp=_ts(8),
                ),
            ],
            proposalId="prop-009",
        ),
    )
    store.add_incident(inc9)

    prop9 = FixProposal(
        id="prop-009",
        incidentId="inc-009",
        actionType=ActionType.PATCH_CONFIG,
        actionPayload={
            "configMap": "analytics-collector-config",
            "namespace": "production",
            "patch": {"retention_days": "7"},
            "currentValue": {"retention_days": "30"},
        },
        twinnable=True,
        createdAt=_ts(7),
    )
    store.add_proposal(prop9)

    # ── 10. RESOLVED via human approval (chaos test) ──
    inc10 = Incident(
        id="inc-010",
        createdAt=_ts(1200),
        severity=Severity.P2,
        status=IncidentStatus.RESOLVED,
        service="inventory-service",
        cluster="prod-eu-1",
        triggerSource=TriggerSource.CHAOS_TEST,
        rawTelemetryRefs=["chaos:pod-kill-inventory", "metric:availability"],
        diagnosis=Diagnosis(
            rootCause="Chaos test: pod-kill experiment revealed insufficient replica count for availability SLA",
            confidence=0.99,
            reasoningTrace=[
                ReasoningStep(
                    step=1,
                    action="Analyzed chaos test results",
                    observation="With 2 replicas, killing 1 pod caused 30s availability gap",
                    reasoning="Minimum 3 replicas needed for zero-downtime pod loss",
                    timestamp=_ts(1198),
                ),
            ],
            proposalId="prop-010",
        ),
    )
    store.add_incident(inc10)

    prop10 = FixProposal(
        id="prop-010",
        incidentId="inc-010",
        actionType=ActionType.SCALE,
        actionPayload={
            "deployment": "inventory-service",
            "namespace": "production",
            "currentReplicas": 2,
            "targetReplicas": 3,
        },
        twinnable=True,
        createdAt=_ts(1196),
    )
    store.add_proposal(prop10)

    dr10 = DryRunResult(
        id="dr-010",
        proposalId="prop-010",
        startedAt=_ts(1195),
        completedAt=_ts(1190),
        outcome=DryRunOutcome.CONFIRMED_FIX,
        healthDelta={"availability_gap_seconds": -30.0, "replica_count": 1.0},
        tfsAtDecision=0.76,
    )
    store.add_dry_run(dr10)

    dec10 = Decision(
        id="dec-010",
        proposalId="prop-010",
        dryRunResultId="dr-010",
        verdict=Verdict.ESCALATED,
        tfsAtDecision=0.76,
        thresholdAtDecision=0.80,
        reason="TFS 0.76 below threshold 0.80",
        decidedAt=_ts(1190),
        decidedBy="system",
    )
    store.add_decision(dec10)

    # Simulate human approval
    dec10_approved = Decision(
        id="dec-010",
        proposalId="prop-010",
        dryRunResultId="dr-010",
        verdict=Verdict.AUTO_PROMOTED,  # Updated after human approval
        tfsAtDecision=0.76,
        thresholdAtDecision=0.80,
        reason="Human approved: chaos test validated fix, proceeding despite low TFS",
        decidedAt=_ts(1185),
        decidedBy={"userId": "user-approver-1"},
    )
    store.update_decision(dec10_approved)

    prom10 = Promotion(
        id="prom-010",
        decisionId="dec-010",
        appliedAt=_ts(1184),
        status=PromotionStatus.APPLIED,
    )
    store.add_promotion(prom10)


def _seed_audit_entries() -> None:
    """Generate audit entries for all seeded actions."""
    entries = [
        AuditEntry(
            id="audit-001",
            entityType=AuditEntityType.INCIDENT,
            entityId="inc-001",
            actor="system",
            action="incident.created",
            after={"severity": "P2", "service": "payment-service"},
            timestamp=_ts(180),
        ),
        AuditEntry(
            id="audit-002",
            entityType=AuditEntityType.DECISION,
            entityId="dec-001",
            actor="system",
            action="decision.auto_promoted",
            after={"verdict": "auto_promoted", "tfs": 0.87},
            timestamp=_ts(170),
        ),
        AuditEntry(
            id="audit-003",
            entityType=AuditEntityType.PROMOTION,
            entityId="prom-001",
            actor="system",
            action="promotion.applied",
            after={"status": "applied"},
            timestamp=_ts(169),
        ),
        AuditEntry(
            id="audit-004",
            entityType=AuditEntityType.INCIDENT,
            entityId="inc-002",
            actor="system",
            action="incident.created",
            after={"severity": "P1", "service": "order-gateway"},
            timestamp=_ts(45),
        ),
        AuditEntry(
            id="audit-005",
            entityType=AuditEntityType.DECISION,
            entityId="dec-002",
            actor="system",
            action="decision.escalated",
            after={"verdict": "escalated", "tfs": 0.72, "reason": "TFS below threshold"},
            timestamp=_ts(35),
        ),
        AuditEntry(
            id="audit-006",
            entityType=AuditEntityType.DECISION,
            entityId="dec-006",
            actor={"userId": "user-approver-1"},
            action="decision.rejected",
            after={"verdict": "rejected", "reason": "Dry-run showed no effect"},
            timestamp=_ts(488),
        ),
        AuditEntry(
            id="audit-007",
            entityType=AuditEntityType.PROMOTION,
            entityId="prom-008",
            actor="system",
            action="promotion.rolled_back",
            before={"status": "applied"},
            after={"status": "rolled_back"},
            timestamp=_ts(700),
        ),
        AuditEntry(
            id="audit-008",
            entityType=AuditEntityType.POLICY_CHANGE,
            entityId="policy-v1",
            actor={"userId": "user-admin-1"},
            action="policy.created",
            after={"tfsThreshold": 0.80, "escalationSlaMinutes": 15},
            timestamp=_ts(1440),
        ),
        AuditEntry(
            id="audit-009",
            entityType=AuditEntityType.DECISION,
            entityId="dec-007",
            actor="system",
            action="decision.escalated",
            after={"verdict": "escalated", "reason": "Non-twinnable action"},
            timestamp=_ts(27),
        ),
        AuditEntry(
            id="audit-010",
            entityType=AuditEntityType.INCIDENT,
            entityId="inc-004",
            actor="system",
            action="incident.created",
            after={"severity": "P3", "service": "notification-worker"},
            timestamp=_ts(5),
        ),
    ]
    for entry in entries:
        store.add_audit_entry(entry)
