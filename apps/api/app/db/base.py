"""The storage interface every backend implements.

Two backends exist:

* ``MemoryStore`` (``app.db.memory``): dictionaries in one process. Default for tests and
  local demos, and for any run without ``TWYN_DATABASE_URL``.
* ``SqlStore`` (``app.db.sql``): Postgres in production (SQLite works for tests), with the
  schema managed by Alembic. Several API replicas can share it.

Rules both backends keep:

* The audit log is append-only. There is no update or delete for audit entries, and the
  Postgres schema refuses ``UPDATE`` and ``DELETE`` on that table with a trigger.
* ``acquire_lock`` is atomic: two callers can never both hold the same key.
* ``mark_paged`` is atomic: it returns True to exactly one caller per decision.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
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


class AuditWriteError(RuntimeError):
    """The audit entry could not be written. Callers that need audit-first must stop."""


def _page(items: list, page: int, page_size: int) -> tuple[list, int]:
    start = (page - 1) * page_size
    return items[start : start + page_size], len(items)


class BaseStore(ABC):
    backend: str = "base"

    # ── Incidents ──
    @abstractmethod
    def get_incident(self, incident_id: str) -> Optional[Incident]: ...

    @abstractmethod
    def all_incidents(self) -> list[Incident]:
        """Every incident, newest first."""

    def list_incidents(
        self,
        status: Optional[str] = None,
        severity: Optional[str] = None,
        service: Optional[str] = None,
        cluster: Optional[str] = None,
        page: int = 1,
        page_size: int = 20,
        clusters: Optional[list[str]] = None,
    ) -> tuple[list[Incident], int]:
        items = self.all_incidents()
        if status:
            items = [i for i in items if i.status.value == status]
        if severity:
            items = [i for i in items if i.severity.value == severity]
        if service:
            items = [i for i in items if i.service == service]
        if cluster:
            items = [i for i in items if i.cluster == cluster]
        if clusters is not None:
            items = [i for i in items if i.cluster in clusters]
        return _page(items, page, page_size)

    @abstractmethod
    def add_incident(self, incident: Incident) -> None: ...

    @abstractmethod
    def update_incident(self, incident: Incident) -> None: ...

    # ── Proposals ──
    @abstractmethod
    def get_proposal(self, proposal_id: str) -> Optional[FixProposal]: ...

    @abstractmethod
    def list_proposals_for_incident(self, incident_id: str) -> list[FixProposal]: ...

    @abstractmethod
    def add_proposal(self, proposal: FixProposal) -> None: ...

    # ── Dry runs ──
    @abstractmethod
    def get_dry_run(self, dry_run_id: str) -> Optional[DryRunResult]: ...

    @abstractmethod
    def get_dry_run_for_proposal(self, proposal_id: str) -> Optional[DryRunResult]:
        """The latest dry-run of a proposal."""

    @abstractmethod
    def add_dry_run(self, dry_run: DryRunResult) -> None: ...

    # ── Decisions ──
    @abstractmethod
    def get_decision(self, decision_id: str) -> Optional[Decision]: ...

    @abstractmethod
    def all_decisions(self) -> list[Decision]:
        """Every decision, newest first."""

    def list_decisions(
        self,
        verdict: Optional[str] = None,
        page: int = 1,
        page_size: int = 20,
        proposal_ids: Optional[set[str]] = None,
    ) -> tuple[list[Decision], int]:
        items = self.all_decisions()
        if verdict:
            items = [d for d in items if d.verdict.value == verdict]
        if proposal_ids is not None:
            items = [d for d in items if d.proposal_id in proposal_ids]
        return _page(items, page, page_size)

    @abstractmethod
    def add_decision(self, decision: Decision) -> None: ...

    @abstractmethod
    def update_decision(self, decision: Decision) -> None: ...

    # ── Promotions ──
    @abstractmethod
    def get_promotion(self, promotion_id: str) -> Optional[Promotion]: ...

    @abstractmethod
    def list_promotions(self, decision_id: Optional[str] = None) -> list[Promotion]:
        """Promotions, newest first, optionally for one decision."""

    @abstractmethod
    def add_promotion(self, promotion: Promotion) -> None: ...

    @abstractmethod
    def update_promotion(self, promotion: Promotion) -> None: ...

    # ── Audit (append-only) ──
    @abstractmethod
    def all_audit_entries(self, entity_type: Optional[str] = None) -> list[AuditEntry]:
        """Audit entries, newest first."""

    def list_audit_entries(
        self,
        entity_type: Optional[str] = None,
        page: int = 1,
        page_size: int = 50,
    ) -> tuple[list[AuditEntry], int]:
        return _page(self.all_audit_entries(entity_type), page, page_size)

    @abstractmethod
    def get_audit_entry(self, entry_id: str) -> Optional[AuditEntry]: ...

    @abstractmethod
    def add_audit_entry(self, entry: AuditEntry) -> None:
        """Append one entry. Raises ``AuditWriteError`` if it was not stored."""

    # ── Users and credentials ──
    @abstractmethod
    def get_user(self, user_id: str) -> Optional[User]: ...

    @abstractmethod
    def get_user_by_username(self, username: str) -> Optional[User]: ...

    @abstractmethod
    def add_user(self, user: User, password_hash: Optional[str] = None) -> None:
        """Create or replace a user. A ``None`` hash keeps the stored one."""

    @abstractmethod
    def get_password_hash(self, user_id: str) -> Optional[str]: ...

    @abstractmethod
    def count_users(self) -> int: ...

    @abstractmethod
    def list_users(self) -> list[User]:
        """Every user, by username."""

    @abstractmethod
    def set_user_active(self, user_id: str, active: bool) -> None: ...

    @abstractmethod
    def is_user_active(self, user_id: str) -> bool:
        """False for a deactivated user. Their tokens stop working at once."""

    @abstractmethod
    def link_sso_identity(self, user_id: str, subject: str) -> None:
        """Remember which identity-provider subject (issuer + sub) signs in as this user."""

    @abstractmethod
    def get_user_by_sso_identity(self, subject: str) -> Optional[User]: ...

    @abstractmethod
    def end_user_sessions(self, user_id: str, before: float) -> None:
        """Tokens issued to this user before ``before`` (unix time) stop working."""

    @abstractmethod
    def sessions_valid_after(self, user_id: str) -> float: ...

    # ── Sessions ──
    @abstractmethod
    def revoke_token(self, jti: str, expires_at: float) -> bool:
        """Revoke a token id. True only for the caller that revoked it first."""

    @abstractmethod
    def is_token_revoked(self, jti: str) -> bool: ...

    # ── Deployment locks ──
    @abstractmethod
    def acquire_lock(self, key: str, owner: str, ttl_seconds: float) -> bool:
        """Take ``key`` for ``owner`` unless someone else holds an unexpired lock on it."""

    @abstractmethod
    def release_lock(self, key: str, owner: str) -> None:
        """Release ``key`` if ``owner`` still holds it."""

    @abstractmethod
    def get_lock_owner(self, key: str) -> Optional[str]: ...

    # ── SLA paging ──
    @abstractmethod
    def mark_paged(self, decision_id: str, paged_at: str) -> bool:
        """Record that on-call was paged for a decision. True only the first time."""

    # ── Policy ──
    @abstractmethod
    def get_policy(self) -> Optional[Policy]: ...

    @abstractmethod
    def set_policy(self, policy: Policy, version: PolicyVersion) -> None: ...

    @abstractmethod
    def get_policy_history(self) -> list[PolicyVersion]:
        """Every policy version, oldest first."""

    # ── TFS history ──
    @abstractmethod
    def add_tfs_snapshot(self, snapshot: TwinFidelitySnapshot) -> None: ...

    @abstractmethod
    def get_tfs_history(self, limit: int = 100) -> list[TwinFidelitySnapshot]:
        """The latest ``limit`` snapshots, oldest first."""

    def get_latest_tfs(self) -> Optional[TwinFidelitySnapshot]:
        h = self.get_tfs_history(limit=1)
        return h[-1] if h else None

    # ── Housekeeping ──
    @abstractmethod
    def counts(self) -> dict[str, int]: ...

    @abstractmethod
    def reset(self) -> None:
        """Delete everything. Only for tests and demo reseeding, never in production."""

    def ping(self) -> bool:
        return True
