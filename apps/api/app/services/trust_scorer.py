"""Trust Scorer — computes TFS from weighted components per Policy (PRD §9).

TFS = w1·traffic_similarity + w2·config_parity + w3·data_freshness + w4·twin_stability

data_freshness is normalized: fresher → higher score.
"""

from __future__ import annotations

from app.models.policy import Policy, PolicyWeights
from app.models.twin import TwinFidelitySnapshot


# Maximum acceptable freshness in seconds (beyond this → score = 0)
MAX_FRESHNESS_SECONDS = 3600.0


def normalize_freshness(seconds: float) -> float:
    """Convert freshness seconds to a 0–1 score (lower seconds → higher score)."""
    if seconds <= 0:
        return 1.0
    if seconds >= MAX_FRESHNESS_SECONDS:
        return 0.0
    return 1.0 - (seconds / MAX_FRESHNESS_SECONDS)


def compute_tfs(
    traffic_similarity: float,
    config_parity: float,
    data_freshness_seconds: float,
    twin_stability: float,
    weights: PolicyWeights,
) -> float:
    """Compute the Twin Fidelity Score from components and policy weights."""
    freshness_score = normalize_freshness(data_freshness_seconds)

    tfs = (
        weights.traffic * traffic_similarity
        + weights.config_parity * config_parity
        + weights.data_freshness * freshness_score
        + weights.stability * twin_stability
    )

    return round(max(0.0, min(1.0, tfs)), 4)


def should_auto_promote(tfs: float, dry_run_confirmed: bool, threshold: float) -> bool:
    """Decision gate logic: auto-promote only when BOTH conditions are met."""
    return tfs >= threshold and dry_run_confirmed
