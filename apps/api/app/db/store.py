"""In-memory data store — swap for SQLAlchemy/Postgres later.

The store is a simple dictionary-based implementation that holds all entities.
It exposes a clean interface so the swap to a real DB is a drop-in replacement:
just re-implement the same methods backed by a session/connection pool.
"""

from __future__ import annotations

import logging
from typing import Optional

from app.models.audit import AuditEntry
from app.models.auth import User
from app.models.decision import Decision
from app.models.dry_run import DryRunResult
from app.models.incident import Incident
from app.models.policy import Policy, PolicyVersion
from app.models.promotion import Promotion
from app.models.proposal import FixProposal
from app.models.twin import TwinFidelitySnapshot

logger = logging.getLogger(__name__)


class Store:
    """In-memory data store singleton."""

    def __init__(self) -> None:
        self.incidents: dict[str, Incident] = {}
        self.proposals: dict[str, FixProposal] = {}
        self.dry_runs: dict[str, DryRunResult] = {}
        self.decisions: dict[str, Decision] = {}
        self.promotions: dict[str, Promotion] = {}
        self.audit_entries: dict[str, AuditEntry] = {}
        self.tfs_history: list[TwinFidelitySnapshot] = []
        self.users: dict[str, User] = {}
        self.policy: Optional[Policy] = None
        self.policy_history: list[PolicyVersion] = []

    # ── Incidents ──

    def get_incident(self, incident_id: str) -> Optional[Incident]:
        return self.incidents.get(incident_id)

    def list_incidents(
        self,
        status: Optional[str] = None,
        severity: Optional[str] = None,
        service: Optional[str] = None,
        cluster: Optional[str] = None,
        page: int = 1,
        page_size: int = 20,
    ) -> tuple[list[Incident], int]:
        items = list(self.incidents.values())
        if status:
            items = [i for i in items if i.status.value == status]
        if severity:
            items = [i for i in items if i.severity.value == severity]
        if service:
            items = [i for i in items if i.service == service]
        if cluster:
            items = [i for i in items if i.cluster == cluster]
        # Sort by created_at descending
        items.sort(key=lambda x: x.created_at, reverse=True)
        total = len(items)
        start = (page - 1) * page_size
        return items[start : start + page_size], total

    def add_incident(self, incident: Incident) -> None:
        self.incidents[incident.id] = incident

    def update_incident(self, incident: Incident) -> None:
        self.incidents[incident.id] = incident

    # ── Proposals ──

    def get_proposal(self, proposal_id: str) -> Optional[FixProposal]:
        return self.proposals.get(proposal_id)

    def list_proposals_for_incident(self, incident_id: str) -> list[FixProposal]:
        return [p for p in self.proposals.values() if p.incident_id == incident_id]

    def add_proposal(self, proposal: FixProposal) -> None:
        self.proposals[proposal.id] = proposal

    # ── Dry Runs ──

    def get_dry_run(self, dry_run_id: str) -> Optional[DryRunResult]:
        return self.dry_runs.get(dry_run_id)

    def get_dry_run_for_proposal(self, proposal_id: str) -> Optional[DryRunResult]:
        for dr in self.dry_runs.values():
            if dr.proposal_id == proposal_id:
                return dr
        return None

    def add_dry_run(self, dry_run: DryRunResult) -> None:
        self.dry_runs[dry_run.id] = dry_run

    # ── Decisions ──

    def get_decision(self, decision_id: str) -> Optional[Decision]:
        return self.decisions.get(decision_id)

    def list_decisions(
        self,
        verdict: Optional[str] = None,
        page: int = 1,
        page_size: int = 20,
    ) -> tuple[list[Decision], int]:
        items = list(self.decisions.values())
        if verdict:
            items = [d for d in items if d.verdict.value == verdict]
        items.sort(key=lambda x: x.decided_at, reverse=True)
        total = len(items)
        start = (page - 1) * page_size
        return items[start : start + page_size], total

    def add_decision(self, decision: Decision) -> None:
        self.decisions[decision.id] = decision

    def update_decision(self, decision: Decision) -> None:
        self.decisions[decision.id] = decision

    # ── Promotions ──

    def get_promotion(self, promotion_id: str) -> Optional[Promotion]:
        return self.promotions.get(promotion_id)

    def list_promotions(self, decision_id: Optional[str] = None) -> list[Promotion]:
        items = [
            p for p in self.promotions.values() if decision_id is None or p.decision_id == decision_id
        ]
        items.sort(key=lambda p: p.applied_at, reverse=True)
        return items

    def add_promotion(self, promotion: Promotion) -> None:
        self.promotions[promotion.id] = promotion

    def update_promotion(self, promotion: Promotion) -> None:
        self.promotions[promotion.id] = promotion

    # ── Audit ──

    def list_audit_entries(
        self,
        entity_type: Optional[str] = None,
        page: int = 1,
        page_size: int = 50,
    ) -> tuple[list[AuditEntry], int]:
        items = list(self.audit_entries.values())
        if entity_type:
            items = [a for a in items if a.entity_type.value == entity_type]
        items.sort(key=lambda x: x.timestamp, reverse=True)
        total = len(items)
        start = (page - 1) * page_size
        return items[start : start + page_size], total

    def get_audit_entry(self, entry_id: str) -> Optional[AuditEntry]:
        return self.audit_entries.get(entry_id)

    def add_audit_entry(self, entry: AuditEntry) -> None:
        self.audit_entries[entry.id] = entry

    # ── Users ──

    def get_user(self, user_id: str) -> Optional[User]:
        return self.users.get(user_id)

    def get_user_by_username(self, username: str) -> Optional[User]:
        for u in self.users.values():
            if u.username == username:
                return u
        return None

    # ── Policy ──

    def get_policy(self) -> Optional[Policy]:
        return self.policy

    def set_policy(self, policy: Policy, version: PolicyVersion) -> None:
        self.policy = policy
        self.policy_history.append(version)

    # ── TFS History ──

    def add_tfs_snapshot(self, snapshot: TwinFidelitySnapshot) -> None:
        self.tfs_history.append(snapshot)

    def get_tfs_history(self, limit: int = 100) -> list[TwinFidelitySnapshot]:
        return self.tfs_history[-limit:]

    def get_latest_tfs(self) -> Optional[TwinFidelitySnapshot]:
        return self.tfs_history[-1] if self.tfs_history else None


# Singleton
store = Store()
