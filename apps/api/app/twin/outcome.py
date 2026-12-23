"""Turn before/after health measurements into a dry-run outcome.

Pure functions, so the rules can be unit-tested without a cluster.
"""

from __future__ import annotations

from app.models.dry_run import DryRunOutcome
from app.twin.contracts import HealthSnapshot

# A deployment counts as healthy when every replica is ready, nothing restarted during the
# observation window and (when Prometheus is wired) the error rate is low.
HEALTHY_ERROR_RATE = 0.02
# How much worse the error rate must get before we call the fix harmful.
WORSE_ERROR_MARGIN = 0.05


def is_healthy(h: HealthSnapshot, restarts_during_window: int) -> bool:
    if h.ready_ratio < 1.0 or h.crashing_pods > 0 or restarts_during_window > 0:
        return False
    if h.error_rate is not None and h.error_rate > HEALTHY_ERROR_RATE:
        return False
    return True


def health_delta(before: HealthSnapshot, after: HealthSnapshot) -> dict[str, float]:
    """After minus before, for every metric we have on both sides."""
    delta = {
        "ready_ratio": round(after.ready_ratio - before.ready_ratio, 4),
        "restart_count": float(after.restart_count - before.restart_count),
        "crashing_pods": float(after.crashing_pods - before.crashing_pods),
    }
    if before.error_rate is not None and after.error_rate is not None:
        delta["error_rate"] = round(after.error_rate - before.error_rate, 4)
    if before.latency_p99_ms is not None and after.latency_p99_ms is not None:
        delta["latency_p99_ms"] = round(after.latency_p99_ms - before.latency_p99_ms, 1)
    return delta


def classify(
    before: HealthSnapshot,
    before_restarts_in_window: int,
    after: HealthSnapshot,
    after_restarts_in_window: int,
) -> DryRunOutcome:
    """Decide what the fix did.

    ``*_restarts_in_window`` is how many container restarts happened during the observation
    window before the fix was applied and after it settled.
    """
    was_healthy = is_healthy(before, before_restarts_in_window)
    now_healthy = is_healthy(after, after_restarts_in_window)

    got_worse = (
        after.ready_ratio < before.ready_ratio or after.crashing_pods > before.crashing_pods
    ) or (
        before.error_rate is not None
        and after.error_rate is not None
        and after.error_rate - before.error_rate > WORSE_ERROR_MARGIN
    )

    if was_healthy:
        # The twin never showed the incident, so it cannot vouch for the fix.
        return DryRunOutcome.MADE_WORSE if not now_healthy else DryRunOutcome.INCONCLUSIVE
    if now_healthy:
        return DryRunOutcome.CONFIRMED_FIX
    if got_worse:
        return DryRunOutcome.MADE_WORSE
    return DryRunOutcome.NO_EFFECT


def worst(samples: list[HealthSnapshot]) -> HealthSnapshot:
    """The least healthy of several samples taken across an observation window."""
    return min(
        samples,
        key=lambda h: (
            h.ready_ratio,
            -h.crashing_pods,
            -(h.error_rate or 0.0),
        ),
    )
