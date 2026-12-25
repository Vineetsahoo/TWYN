"""From dry-run to production: the gate, and the contract a ``ProductionApplier`` plugs into.

Nothing here depends on which applier is installed, so the Kubernetes one (handoff step 1) has
to keep these passing.
"""

from __future__ import annotations

import asyncio
import itertools

import pytest

from app.db.base import AuditWriteError
from app.db.store import store
from app.models.decision import DecidedBy, Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.incident import IncidentStatus
from app.models.policy import Policy, PolicyWeights
from app.models.proposal import FixProposal
from app.models.twin import TwinFidelitySnapshot
from app.services import promotion, remediation
from app.services.decision_gate import make_decision
from app.services.promotion import PromotionRefused, RecordOnlyApplier
from app.twin.fake import FakeDryRunner
from tests.utils import auth, client

LOCK = "deploy:prod-eu-1/production/analytics-collector"


class Applier:
    """Records each call and what was already true when it was made."""

    def __init__(self, error: Exception | None = None):
        self.calls, self.error = [], error

    def _record(self, what, *ids):
        audit = [a.action for a in store.all_audit_entries("promotion")]
        locks = [k for k in (LOCK,) if store.get_lock_owner(k)]
        self.calls.append((what, *ids, audit[0], bool(locks)))
        if self.error:
            raise self.error

    async def apply(self, proposal, incident):
        self._record("apply", proposal.id, incident.id)

    async def rollback(self, promo, proposal, incident):
        self._record("rollback", promo.id, proposal.id)


@pytest.fixture
def applier():
    a = Applier()
    promotion.set_applier(a)
    yield a
    promotion.set_applier(RecordOnlyApplier())


@pytest.fixture
def twin(monkeypatch):
    """Set what the next dry-run finds, and how far the twin is trusted."""

    def install(outcome=DryRunOutcome.CONFIRMED_FIX, tfs=0.9, error=None):
        class Runner:
            async def run_dry_run(self, proposal, current_tfs):
                if error:
                    raise error
                return DryRunResult(
                    id="dr-test",
                    proposalId=proposal.id,
                    startedAt="2999-01-01T00:00:00+00:00",
                    outcome=outcome,
                    tfsAtDecision=current_tfs,
                )

        monkeypatch.setattr(remediation, "get_dry_runner", Runner)
        store.add_tfs_snapshot(
            TwinFidelitySnapshot(
                timestamp="2999-01-01T00:00:00+00:00",
                trafficSimilarity=tfs,
                configParity=tfs,
                dataFreshnessSeconds=0,
                twinStability=tfs,
                tfs=tfs,
            )
        )

    return install


def dry_run():
    return client.post("/api/v1/proposals/prop-009/dry-run?wait=true", headers=auth("approver"))


def status(incident="inc-009"):
    return store.get_incident(incident).status


# ── The gate itself ──

POLICY = Policy(
    tfsThreshold=0.8,
    weights=PolicyWeights(traffic=0.3, configParity=0.3, dataFreshness=0.2, stability=0.2),
    escalationSlaMinutes=15,
)


@pytest.mark.parametrize(
    "outcome,tfs,twinnable",
    list(itertools.product(DryRunOutcome, (0.0, 0.7999, 0.8, 1.0), (True, False))),
)
def test_gate_truth_table(outcome, tfs, twinnable):
    """Promote if and only if confirmed AND trusted AND twinnable. Every combination."""
    p = FixProposal(
        id="p", incidentId="i", actionType="scale", twinnable=twinnable, createdAt="now"
    )
    dr = DryRunResult(id="d", proposalId="p", startedAt="now", outcome=outcome, tfsAtDecision=tfs)
    d = make_decision("dec", p, dr, POLICY, tfs, "now")
    should = outcome == DryRunOutcome.CONFIRMED_FIX and tfs >= 0.8 and twinnable
    assert d.verdict == (Verdict.AUTO_PROMOTED if should else Verdict.ESCALATED)
    assert d.reason and d.decided_by == "system"


# ── Dry-run to gate to production ──


def test_a_confirmed_fix_on_a_trusted_twin_reaches_production_once(applier, twin):
    twin()
    assert dry_run().status_code == 200
    # Audited and locked before production was touched.
    assert applier.calls == [("apply", "prop-009", "inc-009", "promotion.started", True)]
    assert status() == IncidentStatus.PROMOTED
    assert store.get_lock_owner(LOCK) is None


@pytest.mark.parametrize(
    "outcome,tfs",
    [
        *((o, 0.95) for o in DryRunOutcome if o != DryRunOutcome.CONFIRMED_FIX),
        (DryRunOutcome.CONFIRMED_FIX, 0.79),
    ],
)
def test_everything_else_waits_for_a_human(applier, twin, outcome, tfs):
    twin(outcome, tfs)
    dry_run()
    assert applier.calls == []
    assert status() == IncidentStatus.AWAITING_APPROVAL
    assert store.get_lock_owner(LOCK) is None


def test_a_human_can_then_approve_it(applier, twin):
    twin(DryRunOutcome.NO_EFFECT)
    dry_run()
    d = store.list_decisions(page_size=1)[0][0]
    res = client.post(f"/api/v1/decisions/{d.id}/approve", headers=auth("approver"))
    assert res.status_code == 200 and res.json()["decidedBy"] == {"userId": "user-approver-1"}
    assert len(applier.calls) == 1 and status() == IncidentStatus.PROMOTED
    # and only once
    again = client.post(f"/api/v1/decisions/{d.id}/approve", headers=auth("approver"))
    assert again.status_code == 400 and len(applier.calls) == 1


def test_rejecting_never_touches_production(applier, twin):
    twin(DryRunOutcome.NO_EFFECT)
    dry_run()
    d = store.list_decisions(page_size=1)[0][0]
    url = f"/api/v1/decisions/{d.id}/reject"
    assert client.post(url, json={"reason": "no"}, headers=auth("approver")).status_code == 422
    assert client.post(url, json={"reason": "risky"}, headers=auth("approver")).status_code == 200
    assert client.post(url, json={"reason": "risky"}, headers=auth("approver")).status_code == 400
    assert applier.calls == [] and status() == IncidentStatus.REJECTED


def test_a_crashing_dry_run_fails_the_incident_and_frees_the_deployment(twin):
    twin(error=RuntimeError("boom"))
    with pytest.raises(RuntimeError):
        dry_run()
    assert status() == IncidentStatus.FAILED
    assert store.get_lock_owner(LOCK) is None


def test_the_same_proposal_cannot_dry_run_twice_at_once(monkeypatch):
    monkeypatch.setattr(remediation, "is_running", lambda pid: True)
    assert dry_run().status_code == 409


def test_applying_fails(applier, twin):
    applier.error = RuntimeError("cluster said no")
    twin()
    dry_run()
    promo = store.list_promotions()[0]
    assert promo.status.value == "failed" and status() == IncidentStatus.FAILED
    assert store.all_audit_entries("promotion")[0].action == "promotion.failed"
    assert store.get_lock_owner(LOCK) is None


# ── Ways an unverified fix used to get through ──


def dry_run_009():
    assert dry_run().status_code == 200
    return status()


def test_a_twin_that_was_never_measured_is_not_trusted(monkeypatch):
    monkeypatch.setattr(store.target, "get_latest_tfs", lambda: None)
    assert dry_run_009() != IncidentStatus.PROMOTED


def test_cancelling_during_a_dry_run_stops_the_promotion(monkeypatch):
    class CancelledMeanwhile(FakeDryRunner):
        async def run_dry_run(self, proposal, current_tfs):
            res = client.post("/api/v1/incidents/inc-009/cancel", headers=auth("approver"))
            assert res.status_code == 200
            return await super().run_dry_run(proposal, current_tfs)

    monkeypatch.setattr(remediation, "get_dry_runner", CancelledMeanwhile)
    assert dry_run_009() != IncidentStatus.PROMOTED


def test_blocking_an_action_type_applies_to_waiting_proposals():
    kind = store.get_proposal("prop-009").action_type.value
    body = {"escalationSlaMinutes": 15, "nonTwinnableActionTypes": [kind]}
    res = client.put("/api/v1/policies/escalation-rules", json=body, headers=auth())
    assert res.status_code == 200
    assert dry_run_009() != IncidentStatus.PROMOTED


def test_weights_must_add_up_to_one():
    w = dict.fromkeys(("traffic", "configParity", "dataFreshness", "stability"), 1)
    res = client.put("/api/v1/policies/weights", json={"weights": w}, headers=auth())
    assert res.status_code == 422, "a twin at 0.3 on every signal now scores 1.0"


def test_a_cancelled_fix_cannot_be_approved_later(applier):
    """Cancelling while it waits for approval also takes it off the approval queue."""
    incident = store.get_proposal(store.get_decision("dec-002").proposal_id).incident_id
    res = client.post(f"/api/v1/incidents/{incident}/cancel", headers=auth("approver"))
    assert res.status_code == 200
    res = client.post("/api/v1/decisions/dec-002/approve", headers=auth("approver"))
    assert res.status_code == 400 and applier.calls == []
    assert store.all_audit_entries("decision")[0].action == "decision.cancelled"


def test_cancelling_is_not_undone_by_a_dry_run_that_then_crashes(monkeypatch):
    class Crashes:
        async def run_dry_run(self, proposal, current_tfs):
            client.post("/api/v1/incidents/inc-009/cancel", headers=auth("approver"))
            raise RuntimeError("boom")

    monkeypatch.setattr(remediation, "get_dry_runner", Crashes)
    with pytest.raises(RuntimeError):
        dry_run()
    assert status() == IncidentStatus.REJECTED
    assert store.get_lock_owner(LOCK) is None


# ── What the Promotion Service refuses, whoever calls it ──


def refused(decision_id):
    with pytest.raises(PromotionRefused) as e:
        asyncio.run(promotion.promote(decision_id))
    assert e.value.status_code == 409


def test_a_human_rejection_can_never_be_promoted(applier):
    # A human decision skips the evidence check, so its verdict is all that stands in the way.
    d = store.get_decision("dec-002")
    d.verdict, d.decided_by = Verdict.REJECTED, DecidedBy(userId="user-approver-1")
    store.update_decision(d)
    refused("dec-002")
    assert applier.calls == []


def test_a_decision_is_void_once_a_newer_dry_run_exists(applier, twin):
    twin()
    old = store.get_decision("dec-001").model_copy(
        update={"id": "dec-old", "proposal_id": "prop-009", "dry_run_result_id": "dr-old"}
    )
    for run, at in (("dr-old", "2998"), ("dr-newer", "2999")):
        store.add_dry_run(
            DryRunResult(
                id=run,
                proposalId="prop-009",
                startedAt=f"{at}-01-01T00:00:00+00:00",
                outcome=DryRunOutcome.CONFIRMED_FIX,
                tfsAtDecision=0.95,
            )
        )
    store.add_decision(old)
    refused("dec-old")
    assert applier.calls == []


def test_a_decision_only_covers_its_own_proposal():
    with pytest.raises(PromotionRefused, match="different proposal"):
        promotion.check_gate(store.get_decision("dec-001"), store.get_proposal("prop-009"))


# ── Rollback ──


@pytest.fixture
def promoted(applier, twin):
    twin()
    dry_run()
    applier.calls.clear()
    return next(p for p in store.list_promotions() if p.status.value == "applied")


def rollback(promo):
    return client.post(f"/api/v1/promotions/{promo.id}/rollback", headers=auth("approver"))


def test_rollback_undoes_the_original_and_links_to_it(applier, promoted):
    res = rollback(promoted)
    assert res.status_code == 200 and res.json()["rollbackOf"] == promoted.id
    assert applier.calls == [
        ("rollback", promoted.id, "prop-009", "promotion.rollback_started", True)
    ]
    assert store.get_promotion(promoted.id).status.value == "rolled_back"
    assert store.get_lock_owner(LOCK) is None
    assert rollback(promoted).status_code == 400, "a promotion is rolled back once"


def test_a_failed_rollback_leaves_the_promotion_applied(applier, promoted):
    applier.error = RuntimeError("cluster said no")
    assert rollback(promoted).status_code == 502
    assert store.get_promotion(promoted.id).status.value == "applied"
    assert store.all_audit_entries("promotion")[0].action == "promotion.rollback_failed"
    assert store.get_lock_owner(LOCK) is None
    applier.error = None
    assert rollback(promoted).status_code == 200, "and it can be tried again"


def test_no_rollback_without_an_audit_record(applier, promoted, monkeypatch):
    def broken(entry):
        raise AuditWriteError("disk full")

    monkeypatch.setattr(store.target, "add_audit_entry", broken)
    assert rollback(promoted).status_code == 503
    assert applier.calls == []


def test_rollback_waits_for_a_busy_deployment(applier, promoted):
    store.acquire_lock(LOCK, "fix:other", 60)
    assert rollback(promoted).status_code == 409
    assert applier.calls == []


def test_missing_records_are_refused():
    for call in (promotion.promote("nope"), promotion.rollback("nope")):
        with pytest.raises(PromotionRefused) as e:
            asyncio.run(call)
        assert e.value.status_code == 404


# ── Admin override ──


def test_override_in_both_directions(applier):
    url = "/api/v1/decisions/dec-002/override"
    admin = auth("admin")
    body = {"verdict": "auto_promoted", "reason": "known good fix"}
    assert client.post(url, json={**body, "verdict": "escalated"}, headers=admin).status_code == 400
    assert client.post(url, json={**body, "reason": "ok"}, headers=admin).status_code == 422
    assert client.post(url, json=body, headers=admin).status_code == 200
    assert len(applier.calls) == 1
    assert store.all_audit_entries("decision")[0].action == "decision.admin_override"
    assert client.post(url, json=body, headers=admin).status_code == 409, "already promoted"
    assert len(applier.calls) == 1
