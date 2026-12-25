"""End-to-end check of the real twin on the two kind clusters from infra/kind/up.sh.

Run after ``infra/chaos/inject.sh crashloop user-auth-service`` has broken production:

    cd apps/api && set -a && source ../../infra/kind/twin.env && set +a
    python ../../infra/tests/e2e_dry_run.py

It checks, against real clusters, that:
1. the cluster reader sees both clusters and the crash loop in production;
2. config parity drops because production changed and the twin didn't;
3. a fix that does nothing (restart) is not confirmed;
4. the right fix (rollback) is confirmed in the twin, and production is left untouched;
5. a dry-run first resets config that an earlier one left behind in the twin;
6. a resync brings config parity back to 1.
"""

from __future__ import annotations

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "apps", "api"))

from app.models.dry_run import DryRunOutcome  # noqa: E402
from app.models.proposal import FixProposal  # noqa: E402
from app.twin import provider  # noqa: E402

DEP = os.getenv("E2E_DEPLOYMENT", "user-auth-service")
PROD, TWIN = os.environ["TWYN_PROD_CLUSTER"], os.environ["TWYN_TWIN_CLUSTER"]


def proposal(action: str, **payload) -> FixProposal:
    return FixProposal(
        id=f"prop-e2e-{action}",
        incidentId="inc-e2e",
        actionType=action,
        actionPayload={"deployment": DEP, **payload},
        twinnable=True,
        createdAt="2026-01-01T00:00:00Z",
    )


def check(ok: bool, what: str) -> None:
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    if not ok:
        sys.exit(1)


async def wait_for_crashloop(reader) -> None:
    for _ in range(40):
        pods = [
            p for p in await reader.list_pods(PROD, "production") if p.deployment == DEP
        ]
        # A bad release under a rolling update leaves the old pods up and new ones crashing.
        if any(p.restarts > 0 and not p.ready for p in pods):
            return
        await asyncio.sleep(3)
    check(False, f"production {DEP} never went down after the chaos injection")


async def main() -> None:
    assert provider.backend() == "kube", (
        "set TWYN_TWIN_BACKEND=kube (source infra/kind/twin.env)"
    )
    reader = provider.get_cluster_reader()
    source = provider.get_fidelity_source()
    runner = provider.get_dry_runner()

    clusters = await reader.list_clusters()
    check(
        all(c.reachable for c in clusters) and len(clusters) == 2,
        "both clusters reachable",
    )
    await wait_for_crashloop(reader)
    prod_pods = [
        p for p in await reader.list_pods(PROD, "production") if p.deployment == DEP
    ]
    print("      prod pods:", [(p.status, p.restarts) for p in prod_pods])
    check(True, f"production {DEP} is crash-looping")

    before = await source.sample()
    print("      fidelity:", before)
    check(
        before.config_parity < 1.0, f"config parity dropped to {before.config_parity}"
    )
    check(
        0 <= before.traffic_similarity <= 1 and 0 <= before.twin_stability <= 1,
        "TFS inputs in range",
    )

    # As if an earlier patch_config dry-run had left its edit in the twin.
    twin_core = provider._kube()[1].core(TWIN)
    config = f"{DEP}-config"
    twin_core.patch_namespaced_config_map(
        config, "production", {"data": {"LEFT_BY_A_DRY_RUN": "yes"}}
    )

    wrong = await runner.run_dry_run(proposal("restart_pod"), 0.9)
    print("      restart:", wrong.outcome.value, wrong.health_delta)
    check(
        wrong.outcome != DryRunOutcome.CONFIRMED_FIX,
        "restarting a bad release is not confirmed",
    )
    data = twin_core.read_namespaced_config_map(config, "production").data
    check(
        "LEFT_BY_A_DRY_RUN" not in data and "LOG_LEVEL" in data,
        "the dry-run started from production's config",
    )

    right = await runner.run_dry_run(proposal("rollback_deployment"), 0.9)
    print("      rollback:", right.outcome.value, right.health_delta)
    check(
        right.outcome == DryRunOutcome.CONFIRMED_FIX,
        "rolling back is confirmed in the twin",
    )

    prod_after = [
        p for p in await reader.list_pods(PROD, "production") if p.deployment == DEP
    ]
    check(any(not p.ready for p in prod_after), "the dry-run left production untouched")
    twin_pods = [
        p
        for p in await reader.list_pods(TWIN, "production")
        if p.deployment == DEP and p.status != "Terminating"
    ]
    check(
        bool(twin_pods) and all(p.ready for p in twin_pods),
        "the twin is healthy after the fix",
    )

    await source.resync()
    after = await source.sample()
    print("      after resync:", after)
    check(after.config_parity == 1.0, "resync restores config parity")
    check(after.data_freshness_seconds < 120, "resync resets data freshness")


if __name__ == "__main__":
    asyncio.run(main())
