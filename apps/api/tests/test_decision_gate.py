"""Unit tests for the decision gate and the Twin Fidelity Score (PRD sections 5 and 9)."""

from __future__ import annotations

import pytest

from app.models.decision import Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.policy import Policy, PolicyWeights
from app.models.proposal import ActionType, FixProposal
from app.services.decision_gate import make_decision
from app.services.trust_scorer import compute_tfs, normalize_freshness

NOW = "2026-01-01T00:00:00+00:00"
WEIGHTS = PolicyWeights(traffic=0.3, configParity=0.3, dataFreshness=0.2, stability=0.2)
POLICY = Policy(tfsThreshold=0.80, weights=WEIGHTS, escalationSlaMinutes=15, nonTwinnableActionTypes=["custom_script"])


def _proposal(twinnable: bool = True) -> FixProposal:
    action = ActionType.RESTART_POD if twinnable else ActionType.CUSTOM_SCRIPT
    return FixProposal(id="p1", incidentId="i1", actionType=action, twinnable=twinnable, createdAt=NOW)


def _dry_run(outcome: DryRunOutcome) -> DryRunResult:
    return DryRunResult(id="d1", proposalId="p1", startedAt=NOW, outcome=outcome, tfsAtDecision=0.9)


def _decide(tfs: float, outcome: DryRunOutcome, twinnable: bool = True):
    return make_decision("dec1", _proposal(twinnable), _dry_run(outcome), POLICY, tfs, NOW)


def test_auto_promotes_when_tfs_meets_threshold_and_fix_confirmed():
    assert _decide(0.85, DryRunOutcome.CONFIRMED_FIX).verdict == Verdict.AUTO_PROMOTED


def test_threshold_is_inclusive():
    assert _decide(0.80, DryRunOutcome.CONFIRMED_FIX).verdict == Verdict.AUTO_PROMOTED


def test_escalates_when_tfs_below_threshold():
    d = _decide(0.72, DryRunOutcome.CONFIRMED_FIX)
    assert d.verdict == Verdict.ESCALATED
    assert "below threshold" in d.reason


@pytest.mark.parametrize(
    "outcome",
    [DryRunOutcome.NO_EFFECT, DryRunOutcome.MADE_WORSE, DryRunOutcome.INCONCLUSIVE, DryRunOutcome.TIMED_OUT],
)
def test_escalates_when_dry_run_did_not_confirm(outcome):
    d = _decide(0.95, outcome)
    assert d.verdict == Verdict.ESCALATED
    assert outcome.value in d.reason


def test_non_twinnable_always_escalates_even_with_perfect_tfs():
    d = _decide(1.0, DryRunOutcome.CONFIRMED_FIX, twinnable=False)
    assert d.verdict == Verdict.ESCALATED
    assert "non-twinnable" in d.reason


def test_twin_unavailable_escalates_with_zero_tfs():
    d = _decide(0.95, DryRunOutcome.TWIN_UNAVAILABLE)
    assert d.verdict == Verdict.ESCALATED
    assert d.tfs_at_decision == 0.0


def test_freshness_normalisation_bounds():
    assert normalize_freshness(0) == 1.0
    assert normalize_freshness(3600) == 0.0
    assert normalize_freshness(1800) == pytest.approx(0.5)


def test_compute_tfs_weighted_sum():
    # 0.3*0.9 + 0.3*1.0 + 0.2*(1 - 360/3600) + 0.2*0.8 = 0.27 + 0.30 + 0.18 + 0.16
    assert compute_tfs(0.9, 1.0, 360, 0.8, WEIGHTS) == pytest.approx(0.91)


def test_compute_tfs_is_clamped_to_one():
    heavy = PolicyWeights(traffic=1, configParity=1, dataFreshness=1, stability=1)
    assert compute_tfs(1, 1, 0, 1, heavy) == 1.0
