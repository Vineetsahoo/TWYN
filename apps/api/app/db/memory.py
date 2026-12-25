"""In-memory store: one process, no persistence. Used by tests and local demos."""

from __future__ import annotations

import threading
import time
from typing import Optional

from app.db.base import BaseStore
from app.models.audit import AuditEntry
from app.models.auth import User
from app.models.decision import Decision
from app.models.dry_run import DryRunResult
from app.models.incident import Incident
from app.models.policy import Policy, PolicyVersion
from app.models.promotion import Promotion
from app.models.proposal import FixProposal
from app.models.twin import TwinFidelitySnapshot


class MemoryStore(BaseStore):
    backend = "memory"

    def __init__(self) -> None:
        self._mutex = threading.Lock()
        self.reset()

    def reset(self) -> None:
        self.incidents: dict[str, Incident] = {}
        self.proposals: dict[str, FixProposal] = {}
        self.dry_runs: dict[str, DryRunResult] = {}
        self.decisions: dict[str, Decision] = {}
        self.promotions: dict[str, Promotion] = {}
        self._audit: list[AuditEntry] = []
        self._audit_ids: set[str] = set()
        self.tfs_history: list[TwinFidelitySnapshot] = []
        self.users: dict[str, User] = {}
        self._password_hashes: dict[str, str] = {}
        self._inactive: set[str] = set()
        self._sso: dict[str, str] = {}  # subject -> user id
        self._valid_after: dict[str, float] = {}
        self._revoked: dict[str, float] = {}
        self._locks: dict[str, tuple[str, float]] = {}
        self._paged: set[str] = set()
        self.policy: Optional[Policy] = None
        self.policy_history: list[PolicyVersion] = []

    # Copies keep callers from changing stored state without an explicit update call.
    @staticmethod
    def _copy(m):
        return m.model_copy(deep=True) if m is not None else None

    # ── Incidents ──
    def get_incident(self, incident_id: str) -> Optional[Incident]:
        return self._copy(self.incidents.get(incident_id))

    def all_incidents(self) -> list[Incident]:
        items = [self._copy(i) for i in self.incidents.values()]
        items.sort(key=lambda x: x.created_at, reverse=True)
        return items

    def add_incident(self, incident: Incident) -> None:
        self.incidents[incident.id] = self._copy(incident)

    update_incident = add_incident

    # ── Proposals ──
    def get_proposal(self, proposal_id: str) -> Optional[FixProposal]:
        return self._copy(self.proposals.get(proposal_id))

    def list_proposals_for_incident(self, incident_id: str) -> list[FixProposal]:
        return [self._copy(p) for p in self.proposals.values() if p.incident_id == incident_id]

    def add_proposal(self, proposal: FixProposal) -> None:
        self.proposals[proposal.id] = self._copy(proposal)

    # ── Dry runs ──
    def get_dry_run(self, dry_run_id: str) -> Optional[DryRunResult]:
        return self._copy(self.dry_runs.get(dry_run_id))

    def get_dry_run_for_proposal(self, proposal_id: str) -> Optional[DryRunResult]:
        runs = [d for d in self.dry_runs.values() if d.proposal_id == proposal_id]
        runs.sort(key=lambda d: d.started_at)
        return self._copy(runs[-1]) if runs else None

    def add_dry_run(self, dry_run: DryRunResult) -> None:
        self.dry_runs[dry_run.id] = self._copy(dry_run)

    # ── Decisions ──
    def get_decision(self, decision_id: str) -> Optional[Decision]:
        return self._copy(self.decisions.get(decision_id))

    def all_decisions(self) -> list[Decision]:
        items = [self._copy(d) for d in self.decisions.values()]
        items.sort(key=lambda x: x.decided_at, reverse=True)
        return items

    def add_decision(self, decision: Decision) -> None:
        self.decisions[decision.id] = self._copy(decision)

    update_decision = add_decision

    # ── Promotions ──
    def get_promotion(self, promotion_id: str) -> Optional[Promotion]:
        return self._copy(self.promotions.get(promotion_id))

    def list_promotions(self, decision_id: Optional[str] = None) -> list[Promotion]:
        items = [
            self._copy(p)
            for p in self.promotions.values()
            if decision_id is None or p.decision_id == decision_id
        ]
        items.sort(key=lambda p: p.applied_at, reverse=True)
        return items

    def add_promotion(self, promotion: Promotion) -> None:
        self.promotions[promotion.id] = self._copy(promotion)

    update_promotion = add_promotion

    # ── Audit ──
    def all_audit_entries(self, entity_type: Optional[str] = None) -> list[AuditEntry]:
        items = [a for a in self._audit if not entity_type or a.entity_type.value == entity_type]
        items = sorted(items, key=lambda x: x.timestamp, reverse=True)
        return [self._copy(a) for a in items]

    def get_audit_entry(self, entry_id: str) -> Optional[AuditEntry]:
        for a in self._audit:
            if a.id == entry_id:
                return self._copy(a)
        return None

    def add_audit_entry(self, entry: AuditEntry) -> None:
        from app.db.base import AuditWriteError

        with self._mutex:
            if entry.id in self._audit_ids:
                raise AuditWriteError(f"Audit entry {entry.id} already exists")
            self._audit.append(self._copy(entry))
            self._audit_ids.add(entry.id)

    # ── Users ──
    def get_user(self, user_id: str) -> Optional[User]:
        return self._copy(self.users.get(user_id))

    def get_user_by_username(self, username: str) -> Optional[User]:
        for u in self.users.values():
            if u.username == username:
                return self._copy(u)
        return None

    def add_user(self, user: User, password_hash: Optional[str] = None) -> None:
        self.users[user.id] = self._copy(user)
        if password_hash is not None:
            self._password_hashes[user.id] = password_hash

    def get_password_hash(self, user_id: str) -> Optional[str]:
        return self._password_hashes.get(user_id)

    def count_users(self) -> int:
        return len(self.users)

    def list_users(self) -> list[User]:
        return sorted((self._copy(u) for u in self.users.values()), key=lambda u: u.username)

    def set_user_active(self, user_id: str, active: bool) -> None:
        (self._inactive.discard if active else self._inactive.add)(user_id)

    def is_user_active(self, user_id: str) -> bool:
        return user_id in self.users and user_id not in self._inactive

    def link_sso_identity(self, user_id: str, subject: str) -> None:
        self._sso[subject] = user_id

    def get_user_by_sso_identity(self, subject: str) -> Optional[User]:
        uid = self._sso.get(subject)
        return self.get_user(uid) if uid else None

    def end_user_sessions(self, user_id: str, before: float) -> None:
        self._valid_after[user_id] = before

    def sessions_valid_after(self, user_id: str) -> float:
        return self._valid_after.get(user_id, 0.0)

    # ── Sessions ──
    def revoke_token(self, jti: str, expires_at: float) -> bool:
        now = time.time()
        with self._mutex:
            self._revoked = {k: v for k, v in self._revoked.items() if v > now}
            if jti in self._revoked:
                return False
            self._revoked[jti] = expires_at
            return True

    def is_token_revoked(self, jti: str) -> bool:
        return jti in self._revoked

    # ── Locks ──
    def acquire_lock(self, key: str, owner: str, ttl_seconds: float) -> bool:
        now = time.time()
        with self._mutex:
            held = self._locks.get(key)
            if held and held[1] > now and held[0] != owner:
                return False
            self._locks[key] = (owner, now + ttl_seconds)
            return True

    def release_lock(self, key: str, owner: str) -> None:
        with self._mutex:
            held = self._locks.get(key)
            if held and held[0] == owner:
                del self._locks[key]

    def get_lock_owner(self, key: str) -> Optional[str]:
        held = self._locks.get(key)
        return held[0] if held and held[1] > time.time() else None

    # ── SLA paging ──
    def mark_paged(self, decision_id: str, paged_at: str) -> bool:
        with self._mutex:
            if decision_id in self._paged:
                return False
            self._paged.add(decision_id)
            return True

    # ── Policy ──
    def get_policy(self) -> Optional[Policy]:
        return self._copy(self.policy)

    def set_policy(self, policy: Policy, version: PolicyVersion) -> None:
        self.policy = self._copy(policy)
        self.policy_history.append(self._copy(version))

    def get_policy_history(self) -> list[PolicyVersion]:
        return [self._copy(v) for v in self.policy_history]

    # ── TFS ──
    def add_tfs_snapshot(self, snapshot: TwinFidelitySnapshot) -> None:
        self.tfs_history.append(self._copy(snapshot))

    def get_tfs_history(self, limit: int = 100) -> list[TwinFidelitySnapshot]:
        return [self._copy(s) for s in self.tfs_history[-limit:]]

    def counts(self) -> dict[str, int]:
        return {
            "incidents": len(self.incidents),
            "proposals": len(self.proposals),
            "dry_runs": len(self.dry_runs),
            "decisions": len(self.decisions),
            "promotions": len(self.promotions),
            "audit_entries": len(self._audit),
            "tfs_snapshots": len(self.tfs_history),
            "users": len(self.users),
        }
