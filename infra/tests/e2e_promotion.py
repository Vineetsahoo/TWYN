"""End-to-end check that a verified fix repairs production, on the two kind clusters.

Run after ``e2e_dry_run.py``, which leaves production broken and the twin in sync with it:

    python ../../infra/tests/e2e_promotion.py

It drives the same code the API does (measured TFS, dry-run, gate, Promotion Service) and checks,
against real clusters, that:
1. a confirmed rollback is promoted without a human, production recovers, and the watcher
   sees that and resolves the incident;
2. production got exactly the release the twin tested;
3. rolling the promotion back restores what was there before;
4. a scale and a config change can be applied and undone;
5. a bad fix that a human approved is rolled back by the watcher, with a trail and an event;
6. a fix is refused once production has changed since its dry-run.
"""

from __future__ import annotations

import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "apps", "api"))

from app.core.events import event_bus  # noqa: E402
from app.db.seed import seed_all  # noqa: E402
from app.db.store import store  # noqa: E402
from app.models.decision import DecidedBy, Decision  # noqa: E402
from app.models.incident import Incident, IncidentStatus  # noqa: E402
from app.models.promotion import PromotionStatus  # noqa: E402
from app.models.proposal import FixProposal  # noqa: E402
from app.models.twin import TwinFidelitySnapshot  # noqa: E402
from app.services import promotion, remediation  # noqa: E402
from app.services.audit import now_iso  # noqa: E402
from app.services.promotion_watch import PromotionWatcher  # noqa: E402
from app.services.trust_scorer import compute_tfs  # noqa: E402
from app.twin import provider  # noqa: E402
from app.twin.applier import NotAppliedError  # noqa: E402
from app.twin.kube import deployment_health, rollout_done, template_key  # noqa: E402

BROKEN, HEALTHY, NS = "user-auth-service", "payment-service", "production"
PROD, TWIN = os.environ["TWYN_PROD_CLUSTER"], os.environ["TWYN_TWIN_CLUSTER"]


def check(ok: bool, what: str) -> None:
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    if not ok:
        sys.exit(1)


def fix(action: str, deployment: str, **payload) -> tuple[FixProposal, Incident]:
    n = f"{action}-{deployment}".replace("_", "-")
    incident = Incident(
        id=f"inc-{n}",
        createdAt=now_iso(),
        severity="P1",
        status="proposal_ready",
        service=deployment,
        cluster=PROD,
        triggerSource="alert",
    )
    proposal = FixProposal(
        id=f"prop-{n}",
        incidentId=incident.id,
        actionType=action,
        actionPayload={"deployment": deployment, **payload},
        createdAt=now_iso(),
    )
    store.add_incident(incident)
    store.add_proposal(proposal)
    return proposal, incident


async def main() -> None:
    clients = provider._kube()[1]
    apps, core = clients.apps(PROD), clients.core(PROD)

    def template(cluster: str, name: str):
        api = clients.apps(cluster)
        dep = api.read_namespaced_deployment(name, NS)
        return template_key(api.api_client.sanitize_for_serialization(dep.spec.template))

    def replicas(name: str) -> int:
        return apps.read_namespaced_deployment(name, NS).spec.replicas

    async def recovered(name: str, seconds: int = 180) -> bool:
        for _ in range(seconds // 3):
            health, dep = deployment_health(apps, core, name, NS)
            if rollout_done(dep) and health.ready_ratio == 1.0:
                return True
            await asyncio.sleep(3)
        print("      last seen:", health)
        return False

    seed_all()  # policy and users, in memory
    applier = provider.get_production_applier()
    check(applier is not None, "the kube backend changes production")
    promotion.set_applier(applier)
    admin = store.get_user_by_username("admin")
    watcher = PromotionWatcher(provider.get_production_health())
    events = {}

    async def live_feed(kind, payload):
        events[kind] = payload

    event_bus.subscribe(live_feed)

    async def watch(promotion_id: str) -> None:
        check(await watcher.check_once() == [promotion_id], "the watcher picked it up")
        await watcher.wait()

    # 1. Measure, dry-run, decide, promote: no human involved.
    f = await provider.get_fidelity_source().sample()
    tfs = compute_tfs(
        f.traffic_similarity,
        f.config_parity,
        f.data_freshness_seconds,
        f.twin_stability,
        store.get_policy().weights,
    )
    store.add_tfs_snapshot(
        TwinFidelitySnapshot(
            timestamp="2999-01-01T00:00:00+00:00",  # newer than the demo history
            trafficSimilarity=f.traffic_similarity,
            configParity=f.config_parity,
            dataFreshnessSeconds=f.data_freshness_seconds,
            twinStability=f.twin_stability,
            tfs=tfs,
        )
    )
    print(f"      measured TFS {tfs:.3f} from", f)

    broken = template(PROD, BROKEN)
    proposal, incident = fix("rollback_deployment", BROKEN)
    key = await remediation.begin(proposal, incident, admin)
    dry_run, decision = await remediation.dry_run_and_decide(proposal, incident, admin, key)
    print("      dry-run:", dry_run.outcome.value, "| gate:", decision.reason)
    status = store.get_incident(incident.id).status
    check(status == IncidentStatus.PROMOTED, f"the fix was promoted automatically ({status.value})")
    promo = store.list_promotions(decision_id=decision.id)[0]
    await watch(promo.id)
    print("      watcher:", events.get("promotion.verified") or events["promotion.not_recovered"])
    status = store.get_incident(incident.id).status
    check(status == IncidentStatus.RESOLVED, f"the watcher saw it recover ({status.value})")
    check(await recovered(BROKEN), "production recovered")
    check(template(PROD, BROKEN) != broken, "production runs another release")
    check(template(PROD, BROKEN) == template(TWIN, BROKEN), "it is the release the twin tested")

    # 2. Undo it.
    await promotion.rollback(promo.id, admin)
    check(template(PROD, BROKEN) == broken, "rolling back restored the earlier release")

    # 3. The other actions, on a healthy service.
    before = replicas(HEALTHY)
    scale, scale_inc = fix("scale", HEALTHY, targetReplicas=before + 1)
    await applier.apply(scale, scale_inc)
    check(replicas(HEALTHY) == before + 1, "scaled up")
    await applier.rollback(promo, scale, scale_inc)
    check(replicas(HEALTHY) == before, "scale undone")

    config = f"{HEALTHY}-config"
    data = core.read_namespaced_config_map(config, NS).data
    new = {"LOG_LEVEL": "debug", "ADDED": "1"}
    patch, patch_inc = fix("patch_config", HEALTHY, configMap=config, data=new)
    await applier.apply(patch, patch_inc)
    check(core.read_namespaced_config_map(config, NS).data == {**data, **new}, "config patched")
    check(await recovered(HEALTHY), "the service came back with the new config")
    await applier.rollback(promo, patch, patch_inc)
    check(core.read_namespaced_config_map(config, NS).data == data, "config undone exactly")
    check(await recovered(HEALTHY), "the service came back with the old config")

    # 4. A human approves a fix that breaks a healthy service: it is undone without anyone.
    good = template(PROD, HEALTHY)
    bad, bad_inc = fix(
        "rollback_deployment", HEALTHY, image="ghcr.io/stefanprodan/podinfo:0.0.0-missing"
    )
    store.add_decision(
        Decision(
            id="dec-bad",
            proposalId=bad.id,
            dryRunResultId="none",
            verdict="auto_promoted",
            tfsAtDecision=0,
            thresholdAtDecision=0.8,
            reason="approved by a human",
            decidedAt=now_iso(),
            decidedBy=DecidedBy(userId=admin.id),
        )
    )
    bad_promo = await promotion.promote("dec-bad")
    check(template(PROD, HEALTHY) != good, "the bad fix reached production")
    await watch(bad_promo.id)
    told = events.get("promotion.not_recovered", {})
    print("      watcher:", told)
    status = store.get_promotion(bad_promo.id).status
    check(status == PromotionStatus.ROLLED_BACK, f"it was rolled back ({status.value})")
    check(template(PROD, HEALTHY) == good, "production runs the release from before it")
    check(await recovered(HEALTHY), "and is healthy")
    check(store.get_incident(bad_inc.id).status == IncidentStatus.FAILED, "the incident failed")
    check(told.get("rolledBack") is True, "the live feed was told")
    # The rollback is a record of its own, linked to the fix it undoes.
    ids = {bad_promo.id} | {p.id for p in store.list_promotions() if p.rollback_of == bad_promo.id}
    trail = {a.action for a in store.all_audit_entries("promotion") if a.entity_id in ids}
    wanted = {"promotion.rolled_back", "promotion.not_recovered"}
    check(wanted <= trail, f"the audit trail has it ({sorted(trail)})")

    # 5. Production changes after the dry-run: its evidence no longer counts.
    core.patch_namespaced_config_map(f"{BROKEN}-config", NS, {"data": {"LOG_LEVEL": "warn"}})
    try:
        await applier.apply(proposal, incident)
        refused = False
    except NotAppliedError as e:
        refused = True
        print("      refused:", e)
    check(refused, "a fix verified against an older production is refused")
    check(template(PROD, BROKEN) == broken, "and production was not touched")


if __name__ == "__main__":
    asyncio.run(main())
