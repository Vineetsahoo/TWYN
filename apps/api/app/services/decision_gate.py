"""Decision Gate — applies policy to decide auto-promote vs escalate (PRD §5, §9).

The gate enforces:
- Non-twinnable actions ALWAYS escalate
- Auto-promotion requires TFS ≥ τ AND dry_run.outcome == confirmed_fix
- Everything else escalates with full TFS breakdown attached
"""

from __future__ import annotations

from app.models.decision import Decision, Verdict
from app.models.dry_run import DryRunOutcome, DryRunResult
from app.models.policy import Policy
from app.models.proposal import FixProposal
from app.services.trust_scorer import should_auto_promote


def make_decision(
    decision_id: str,
    proposal: FixProposal,
    dry_run: DryRunResult,
    policy: Policy,
    current_tfs: float,
    decided_at: str,
) -> Decision:
    """Run the decision gate logic and return a Decision record."""

    # Non-twinnable → always escalate (PRD §11 edge case #7)
    # The policy is read now, not when the proposal was made: it may have changed since.
    if not proposal.twinnable or proposal.action_type.value in policy.non_twinnable_action_types:
        return Decision(
            id=decision_id,
            proposalId=proposal.id,
            dryRunResultId=dry_run.id,
            verdict=Verdict.ESCALATED,
            tfsAtDecision=current_tfs,
            thresholdAtDecision=policy.tfs_threshold,
            reason="Action type is non-twinnable; requires human approval",
            decidedAt=decided_at,
            decidedBy="system",
        )

    # Twin unavailable → always escalate (PRD §11 edge case #1)
    if dry_run.outcome == DryRunOutcome.TWIN_UNAVAILABLE:
        return Decision(
            id=decision_id,
            proposalId=proposal.id,
            dryRunResultId=dry_run.id,
            verdict=Verdict.ESCALATED,
            tfsAtDecision=0.0,
            thresholdAtDecision=policy.tfs_threshold,
            reason="Twin unavailable; cannot verify fix",
            decidedAt=decided_at,
            decidedBy="system",
        )

    # Core gate: TFS ≥ τ AND dry-run confirmed
    dry_run_confirmed = dry_run.outcome == DryRunOutcome.CONFIRMED_FIX

    if should_auto_promote(current_tfs, dry_run_confirmed, policy.tfs_threshold):
        return Decision(
            id=decision_id,
            proposalId=proposal.id,
            dryRunResultId=dry_run.id,
            verdict=Verdict.AUTO_PROMOTED,
            tfsAtDecision=current_tfs,
            thresholdAtDecision=policy.tfs_threshold,
            reason=f"TFS {current_tfs:.2f} ≥ threshold {policy.tfs_threshold:.2f} and dry-run confirmed fix",
            decidedAt=decided_at,
            decidedBy="system",
        )

    # Anything else → escalate with reason
    reasons: list[str] = []
    if current_tfs < policy.tfs_threshold:
        reasons.append(
            f"TFS {current_tfs:.2f} below threshold {policy.tfs_threshold:.2f}"
        )
    if not dry_run_confirmed:
        reasons.append(f"Dry-run outcome: {dry_run.outcome.value}")

    return Decision(
        id=decision_id,
        proposalId=proposal.id,
        dryRunResultId=dry_run.id,
        verdict=Verdict.ESCALATED,
        tfsAtDecision=current_tfs,
        thresholdAtDecision=policy.tfs_threshold,
        reason="; ".join(reasons),
        decidedAt=decided_at,
        decidedBy="system",
    )
