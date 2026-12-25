"""One set of rules, every store: in-memory, SQLite, and Postgres when CI provides it.

The suite runs on the in-memory store by default, so a difference between the two would only
show up in production. These tests are where they are held to the same behaviour.
"""

from __future__ import annotations

import os
import threading

import pytest

from app.db.base import AuditWriteError
from app.db.memory import MemoryStore
from app.db.sql import SqlStore
from app.db.store import run_migrations
from app.models.audit import AuditEntry
from app.models.auth import User, UserRole
from app.models.decision import Decision
from app.models.dry_run import DryRunResult
from app.models.incident import Incident
from app.models.policy import Policy, PolicyVersion
from app.models.promotion import Promotion
from app.models.proposal import FixProposal
from app.models.twin import TwinFidelitySnapshot

PG = os.getenv("TWYN_TEST_DATABASE_URL") or ""
BACKENDS = ["memory", "sqlite"] + (["postgres"] if PG.startswith("postgresql") else [])


@pytest.fixture(params=BACKENDS)
def s(request, tmp_path):
    if request.param == "memory":
        yield MemoryStore()
        return
    url = PG if request.param == "postgres" else f"sqlite:///{tmp_path / 't.db'}"
    run_migrations(url)
    st = SqlStore(url)
    st.reset()
    yield st
    st.reset()
    st.engine.dispose()


def t(n: int) -> str:
    return f"2026-01-01T00:{n:02d}:00+00:00"


def incident(n: int, cluster="prod-eu-1", status="diagnosing", severity="P2", service="a"):
    return Incident(
        id=f"inc-{n}",
        createdAt=t(n),
        severity=severity,
        status=status,
        service=service,
        cluster=cluster,
        triggerSource="alert",
    )


def decision(n: int, verdict="escalated", proposal="p1", by="system"):
    return Decision(
        id=f"dec-{n}",
        proposalId=proposal,
        dryRunResultId="dr",
        verdict=verdict,
        tfsAtDecision=0.7,
        thresholdAtDecision=0.8,
        reason="r",
        decidedAt=t(n),
        decidedBy=by,
    )


def audit(n: int, kind="decision"):
    return AuditEntry(
        id=f"a{n}",
        entityType=kind,
        entityId="e",
        actor={"userId": "u1"},
        action="x",
        after={"nested": {"list": [1, 2.5, None, "é"]}},
        timestamp=t(n),
    )


def test_incidents_filter_scope_and_page(s):
    s.add_incident(incident(1, status="promoted"))
    s.add_incident(incident(2, cluster="prod-us-1", severity="P1"))
    s.add_incident(incident(3, service="b"))
    assert [i.id for i in s.all_incidents()] == ["inc-3", "inc-2", "inc-1"]
    ids = lambda **k: [i.id for i in s.list_incidents(**k)[0]]  # noqa: E731
    assert ids(status="promoted") == ["inc-1"]
    assert ids(severity="P1") == ["inc-2"]
    assert ids(service="b") == ["inc-3"]
    assert ids(cluster="prod-us-1") == ["inc-2"]
    assert ids(clusters=["prod-eu-1"]) == ["inc-3", "inc-1"]
    assert ids(clusters=[]) == [], "a user with no clusters sees nothing"
    page, total = s.list_incidents(page=2, page_size=2)
    assert [i.id for i in page] == ["inc-1"] and total == 3
    assert ids(page=9) == []


def test_a_fetched_object_is_a_copy(s):
    s.add_incident(incident(1))
    got = s.get_incident("inc-1")
    got.service = "changed"
    assert s.get_incident("inc-1").service == "a"
    s.update_incident(got)
    assert s.get_incident("inc-1").service == "changed"
    assert len(s.all_incidents()) == 1


def test_missing_ids_give_none(s):
    getters = "incident proposal dry_run dry_run_for_proposal decision promotion audit_entry"
    for name in f"{getters} user user_by_username password_hash lock_owner".split():
        assert getattr(s, f"get_{name}")("nope") is None, name
    assert s.get_policy() is None and s.get_latest_tfs() is None
    assert s.get_policy_history() == [] and s.get_tfs_history() == []


def test_proposals_and_the_latest_dry_run(s):
    payload = {"deployment": "x", "data": {"k": "v"}, "n": 3}
    p = FixProposal(
        id="p1", incidentId="i1", actionType="scale", actionPayload=payload, createdAt=t(1)
    )
    s.add_proposal(p)
    s.add_proposal(p.model_copy(update={"id": "p2", "incident_id": "i2"}))
    assert s.get_proposal("p1") == p
    assert [x.id for x in s.list_proposals_for_incident("i1")] == ["p1"]
    for n, oid in ((2, "new"), (1, "old")):
        s.add_dry_run(
            DryRunResult(
                id=oid, proposalId="p1", startedAt=t(n), outcome="no_effect", tfsAtDecision=0.5
            )
        )
    assert s.get_dry_run_for_proposal("p1").id == "new"
    assert s.get_dry_run_for_proposal("p2") is None


def test_decisions_filter_and_keep_who_decided(s):
    s.add_decision(decision(1))
    s.add_decision(decision(2, "rejected", "p2", {"userId": "u1"}))
    assert [d.id for d in s.all_decisions()] == ["dec-2", "dec-1"]
    assert [d.id for d in s.list_decisions(verdict="escalated")[0]] == ["dec-1"]
    assert [d.id for d in s.list_decisions(proposal_ids={"p2"})[0]] == ["dec-2"]
    assert s.list_decisions(proposal_ids=set()) == ([], 0)
    assert s.get_decision("dec-2").decided_by.user_id == "u1"
    assert s.get_decision("dec-1").decided_by == "system"
    s.update_decision(decision(1, "rejected"))
    assert s.list_decisions(verdict="escalated")[1] == 0


def test_promotions(s):
    for n, dec in ((1, "d1"), (2, "d2"), (3, "d1")):
        s.add_promotion(Promotion(id=f"p{n}", decisionId=dec, appliedAt=t(n), status="applied"))
    assert [p.id for p in s.list_promotions()] == ["p3", "p2", "p1"]
    assert [p.id for p in s.list_promotions(decision_id="d1")] == ["p3", "p1"]


def test_audit_is_ordered_paged_filtered_and_append_only(s):
    for n in (1, 3, 2):
        s.add_audit_entry(audit(n))
    s.add_audit_entry(audit(4, "promotion"))
    assert [a.id for a in s.all_audit_entries()] == ["a4", "a3", "a2", "a1"]
    page, total = s.list_audit_entries("decision", page=2, page_size=2)
    assert [a.id for a in page] == ["a1"] and total == 3
    assert s.get_audit_entry("a1") == audit(1)
    with pytest.raises(AuditWriteError):
        s.add_audit_entry(audit(1, "promotion"))
    assert s.get_audit_entry("a1").entity_type.value == "decision"


def test_updating_a_user_keeps_the_password(s):
    u = User(id="u1", username="ana", displayName="Ana", role="viewer", clusters=["c1"])
    s.add_user(u, "hash-1")
    s.add_user(u.model_copy(update={"clusters": ["c2"]}))
    assert s.get_password_hash("u1") == "hash-1"
    assert s.get_user_by_username("ana").clusters == ["c2"]
    assert s.count_users() == 1


def test_policy_history(s):
    for v, tau in ((1, 0.8), (2, 0.9)):
        w = {"traffic": 0.3, "configParity": 0.3, "dataFreshness": 0.2, "stability": 0.2}
        p = Policy(tfsThreshold=tau, weights=w, escalationSlaMinutes=15)
        s.set_policy(
            p,
            PolicyVersion(version=v, policy=p, changedAt=t(v), changedBy="a", changeDescription=""),
        )
    assert s.get_policy().tfs_threshold == 0.9
    assert [v.version for v in s.get_policy_history()] == [1, 2]


def test_tfs_history_is_the_latest_oldest_first(s):
    for n in range(5):
        s.add_tfs_snapshot(
            TwinFidelitySnapshot(
                timestamp=t(n),
                trafficSimilarity=1,
                configParity=1,
                dataFreshnessSeconds=n,
                twinStability=1,
                tfs=n / 10,
            )
        )
    assert [x.tfs for x in s.get_tfs_history(limit=3)] == [0.2, 0.3, 0.4]
    assert s.get_latest_tfs().tfs == 0.4


def test_locks(s):
    assert s.acquire_lock("k", "a", 60) and s.acquire_lock("other", "b", 60)
    assert not s.acquire_lock("k", "b", 60)
    assert s.acquire_lock("k", "a", 60), "the holder may refresh"
    s.release_lock("k", "b")
    assert s.get_lock_owner("k") == "a", "only the holder can release"
    s.release_lock("k", "a")
    assert s.get_lock_owner("k") is None
    s.acquire_lock("k", "a", -1)
    assert s.get_lock_owner("k") is None and s.acquire_lock("k", "b", 60), "expired"


@pytest.mark.parametrize("what", ["lock", "page", "token"])
def test_only_one_of_many_racing_callers_wins(s, what):
    if "sqlite" in getattr(s, "url", ""):
        pytest.skip("SQLite serialises writers with file locks; Postgres is the real target")
    start, wins = threading.Barrier(8), []

    def go(n):
        start.wait()
        claim = {
            "lock": lambda: s.acquire_lock("k", f"o{n}", 60),
            "page": lambda: s.mark_paged("d", "now"),
            "token": lambda: s.revoke_token("j", 4102444800),
        }
        if claim[what]():
            wins.append(n)

    threads = [threading.Thread(target=go, args=(n,)) for n in range(8)]
    for x in threads:
        x.start()
    for x in threads:
        x.join()
    assert len(wins) == 1


def test_accounts(s):
    for n in ("bo", "al"):
        s.add_user(User(id=f"u-{n}", username=n, displayName=n, role="viewer"), "hash")
    assert [u.username for u in s.list_users()] == ["al", "bo"]
    assert s.is_user_active("u-al") and not s.is_user_active("nobody")
    s.set_user_active("u-al", False)
    s.link_sso_identity("u-al", "idp|1")
    s.end_user_sessions("u-al", 123.5)
    # Editing the user must not quietly reactivate them, unlink them or revive old sessions.
    s.add_user(s.get_user("u-al").model_copy(update={"role": UserRole.APPROVER}))
    assert not s.is_user_active("u-al") and s.sessions_valid_after("u-al") == 123.5
    assert s.get_user_by_sso_identity("idp|1").role.value == "approver"
    assert s.is_user_active("u-bo") and s.sessions_valid_after("u-bo") == 0
    assert s.get_user_by_sso_identity("idp|2") is None


def test_sessions(s):
    assert s.revoke_token("j", 4102444800) is True
    assert s.revoke_token("j", 4102444800) is False, "single-use codes rely on this"
    assert s.is_token_revoked("j") and not s.is_token_revoked("other")


def test_counts_reset_and_ping(s):
    s.add_incident(incident(1))
    s.add_audit_entry(audit(1))
    assert s.counts()["incidents"] == 1 and s.counts()["audit_entries"] == 1
    s.reset()
    assert set(s.counts().values()) == {0}
    s.add_audit_entry(audit(1))
    assert s.ping()
