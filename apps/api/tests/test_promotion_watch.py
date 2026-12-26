"""After a fix reaches production: did it recover, and what happens when it didn't.

Runs the real applier, Promotion Service and watcher against the in-memory cluster.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from tests.kube_fakes import NS, FakeClients, FakeCluster, fix, kube_settings, template

from app.core.events import event_bus  # isort: skip
from app.db.store import store
from app.models.decision import DecidedBy, Decision
from app.models.incident import Incident, IncidentStatus
from app.models.promotion import Promotion, PromotionStatus
from app.services import promotion
from app.services import promotion_watch as pw
from app.services.audit import now_iso
from app.twin.applier import KubeProductionApplier, KubeProductionHealth

LOCK = "deploy:prod/production/svc"


class Clock:
    """Simulated time: sleeping moves it forward at once. ``at_20s`` runs once, mid-watch."""

    def __init__(self):
        self.now, self.at_20s = 0.0, None

    async def sleep(self, seconds):
        self.now += seconds
        if self.now >= 20 and self.at_20s:
            hook, self.at_20s = self.at_20s, None
            result = hook()
            if asyncio.iscoroutine(result):
                await result
        await asyncio.sleep(0)


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(pw, "_clock", lambda: c.now)
    monkeypatch.setattr(pw, "_sleep", c.sleep)
    assert (pw.settings.PROMOTION_WATCH_SECONDS, pw.POLL_SECONDS) == (120, 5)  # what ships
    return c


@pytest.fixture
def pages(monkeypatch):
    sent = []

    async def page(body, url=""):
        sent.append(body)
        return True

    monkeypatch.setattr(pw, "send_page", page)
    return sent


@pytest.fixture
def events():
    got = []

    async def sub(kind, payload):
        got.append((kind, payload))

    stop = event_bus.subscribe(sub)
    yield got
    stop()


@pytest.fixture
def prod(monkeypatch):
    c = FakeCluster()
    c.config("svc-config", TIMEOUT="5s")
    c.deploy("svc", template("svc", "app:v1", "svc-config"))
    monkeypatch.setattr(promotion, "_applier", promotion.RecordOnlyApplier())
    promotion.set_applier(KubeProductionApplier(kube_settings(), FakeClients(c, FakeCluster())))
    return c


def twin():
    """Never what production looks like, so reading the wrong cluster shows up."""
    c = FakeCluster()
    c.config("svc-config", TIMEOUT="5s")
    c.deploy("svc", template("svc", "app:broken", "svc-config"))
    return c


def watcher(prod, prom=None):
    s = kube_settings(error_rate_query="err")
    return pw.PromotionWatcher(KubeProductionHealth(s, FakeClients(prod, twin()), prom))


async def approve(proposal):
    """What a human approval does: a decision, then the Promotion Service."""
    store.add_incident(
        Incident(
            id="inc-t",
            createdAt=now_iso(),
            severity="P1",
            status="awaiting_approval",
            service="svc",
            cluster="prod",
            triggerSource="alert",
        )
    )
    store.add_proposal(proposal)
    store.add_decision(
        Decision(
            id="dec-t",
            proposalId=proposal.id,
            dryRunResultId="none",
            verdict="auto_promoted",
            tfsAtDecision=0,
            thresholdAtDecision=0.8,
            reason="approved",
            decidedAt=now_iso(),
            decidedBy=DecidedBy(userId="user-approver-1"),
        )
    )
    return await promotion.promote("dec-t")


def run(prod, proposal, clock=None, during=None, prom=None):
    """Promote ``proposal``, then watch it to the end. ``during`` runs 20 seconds in."""

    async def go():
        promo = await approve(proposal)
        if during:
            clock.at_20s = lambda: during(promo)
        w = watcher(prod, prom)
        await w.check_once()
        await w.wait()
        return promo

    return store.get_promotion(asyncio.run(go()).id)


def incident():
    return store.get_incident("inc-t").status


SEEDED: set[str] = set()


@pytest.fixture(autouse=True)
def seeded():
    SEEDED.clear()
    SEEDED.update(a.id for a in store.all_audit_entries("promotion"))


def audit():
    """The trail this test left, oldest first."""
    entries = store.all_audit_entries("promotion")
    return [a.action for a in reversed(entries) if a.id not in SEEDED]


# ── The two outcomes ──


def test_a_fix_that_works_is_verified_and_closes_the_incident(prod, events, pages):
    prod.release("svc", template("svc", "app:broken", "svc-config"))
    p = run(prod, fix("rollback_deployment"))
    assert p.status == PromotionStatus.APPLIED
    assert incident() == IncidentStatus.RESOLVED
    assert audit()[-1] == "promotion.verified"
    assert ("incident.updated", "resolved") in [(k, e.get("status")) for k, e in events]
    assert pages == []
    assert store.get_lock_owner(LOCK) is None


def test_a_fix_that_makes_production_worse_is_rolled_back(prod, events, pages):
    p = run(prod, fix("rollback_deployment", image="app:broken"))
    assert p.status == PromotionStatus.ROLLED_BACK
    assert prod.image("svc") == "app:v1", "production is back to what it was"
    assert incident() == IncidentStatus.FAILED
    assert audit()[-3:] == [
        "promotion.rollback_started",
        "promotion.rolled_back",
        "promotion.not_recovered",
    ]
    kinds = [k for k, _ in events]
    assert "promotion.not_recovered" in kinds and kinds.count("promotion.applied") == 2
    told = dict(events)["promotion.not_recovered"]
    assert told["rolledBack"] is True and told["cluster"] == "prod" and "crashing" in told["reason"]
    assert len(pages) == 1 and "rolled back" in pages[0]["text"]
    assert store.get_lock_owner(LOCK) is None


def test_a_fix_that_does_nothing_is_rolled_back_too(prod, pages):
    prod.release("svc", template("svc", "app:broken", "svc-config"))
    assert run(prod, fix("restart_pod")).status == PromotionStatus.ROLLED_BACK
    assert incident() == IncidentStatus.FAILED and len(pages) == 1


def test_a_high_error_rate_is_not_recovery(prod, pages):
    class Prom:
        async def scalar(self, query, fmt):
            assert fmt == {"deployment": "svc", "namespace": NS}
            return 0.4 if query == "err" else None

    assert run(prod, fix("restart_pod"), prom=Prom()).status == PromotionStatus.ROLLED_BACK


def test_old_pods_still_serving_do_not_hide_a_stuck_rollout(prod, pages, monkeypatch):
    """An image that can't be pulled leaves the old pods up and every one of them ready."""
    monkeypatch.setattr("app.twin.applier.rollout_done", lambda dep: False)
    assert run(prod, fix("restart_pod")).status == PromotionStatus.ROLLED_BACK
    assert "rollout not finished" in pages[0]["text"]


# ── Deciding on steady evidence ──


class Script:
    """Health that follows a list of readings; the last one repeats."""

    def __init__(self, *readings):
        self.readings = list(readings)

    async def sample(self, proposal):
        r = self.readings.pop(0) if len(self.readings) > 1 else self.readings[0]
        if isinstance(r, Exception):
            raise r
        ready, restarts = r
        return pw.HealthSnapshot(3, ready, restarts), True


OK, BAD, BLIND = (3, 0), (1, 0), ConnectionError("no route")


@pytest.mark.parametrize(
    "readings,recovered",
    [
        ([OK], True),
        ([BAD] * 22 + [OK], True),  # up after 110 of the 120 seconds
        ([OK] * 24 + [BAD, OK], True),  # one bad reading near the deadline
        ([OK] * 5 + [BLIND, OK], True),
        ([OK] * 18 + [BAD], False),  # worked at first, then broke
        ([BLIND], False),  # never measured: not trusted
        ([(3, n) for n in range(200)], False),  # ready each time we look, but restarting
        ([OK, BAD] * 200, False),  # never settles
    ],
    ids=["fine", "slow", "blip", "lost-once", "broke-later", "blind", "restarting", "flapping"],
)
def test_it_decides_on_steady_evidence(readings, recovered):
    problem = asyncio.run(pw.observe(Script(*readings), fix("restart_pod"), lambda: True))
    assert (problem is None) is recovered


@pytest.mark.parametrize("reading,recovered", [(OK, True), (BAD, False)])
def test_slow_measurements_that_all_agree_are_steady(clock, monkeypatch, reading, recovered):
    monkeypatch.setattr(pw.settings, "PROMOTION_WATCH_SECONDS", 10)

    class Slow(Script):
        async def sample(self, proposal):
            clock.now += 19
            return await super().sample(proposal)

    problem = asyncio.run(pw.observe(Slow(reading), fix("restart_pod"), lambda: True))
    assert problem is None if recovered else "1 of 3" in problem and "settle" not in problem


def test_a_measurement_that_hangs_counts_as_not_measured(monkeypatch):
    class Hangs:
        async def sample(self, proposal):
            await asyncio.sleep(60)

    monkeypatch.setattr(pw, "SAMPLE_TIMEOUT", 0.01)
    problem = asyncio.run(pw.observe(Hangs(), fix("restart_pod"), lambda: True))
    assert "could not measure" in problem


# ── People and other fixes, meanwhile ──


def test_it_steps_aside_when_a_human_rolls_back_first(prod, clock, pages):
    bad = fix("rollback_deployment", image="app:broken")
    p = run(prod, bad, clock, lambda promo: promotion.rollback(promo.id))
    assert p.status == PromotionStatus.ROLLED_BACK
    assert audit().count("promotion.rolled_back") == 1
    assert not {"promotion.not_recovered", "promotion.verified"} & set(audit()) and pages == []
    assert incident() != IncidentStatus.RESOLVED, "production is fine, but not because of the fix"


def test_no_other_fix_can_start_while_it_watches(prod, clock):
    held = []
    run(prod, fix("restart_pod"), clock, lambda _: held.append(store.get_lock_owner(LOCK)))
    assert held[0] and held[0].startswith("rollback:")


def test_it_never_rolls_back_over_a_release_someone_shipped_meanwhile(prod, clock, pages):
    broken = template("svc", "app:v9-broken", "svc-config")
    p = run(prod, fix("restart_pod"), clock, lambda _: prod.release("svc", broken))
    assert prod.image("svc") == "app:v9-broken"
    assert p.status == PromotionStatus.APPLIED and incident() == IncidentStatus.FAILED
    assert audit()[-1] == "promotion.not_recovered"
    assert pages[0]["rolledBack"] is False
    assert "could not be rolled back" in pages[0]["text"] and "changed since" in pages[0]["text"]


def test_a_rollback_that_fails_once_is_tried_again(prod, clock, pages):
    def flaky(_):
        prod.fail["replace deployment/svc"] = ConnectionError("reset")

    p = run(prod, fix("rollback_deployment", image="app:broken"), clock, flaky)
    assert p.status == PromotionStatus.ROLLED_BACK and prod.image("svc") == "app:v1"


# ── Which promotions are watched ──


def test_each_promotion_is_watched_once_even_with_several_replicas(prod, events):
    async def go():
        await approve(fix("restart_pod"))
        replicas = [watcher(prod) for _ in range(3)]
        started = [await w.check_once() for w in replicas]
        for w in replicas:
            await w.wait()
        again = [await w.check_once() for w in (*replicas, watcher(prod))]
        return started, again

    started, again = asyncio.run(go())
    assert sum(len(s) for s in started) == 1
    assert again == [[]] * 4, "and not again once it is finished"
    assert [k for k, _ in events].count("promotion.verified") == 1


def test_a_lost_audit_write_does_not_page_again(prod, pages, monkeypatch):
    broken = template("svc", "app:v9-broken", "svc-config")

    async def go():
        await approve(fix("restart_pod"))
        prod.release("svc", broken)  # so the rollback is refused and the fix stays applied
        monkeypatch.setattr(pw, "try_write_audit", lambda *a, **k: None)
        w = watcher(prod)
        for _ in range(3):
            await w.check_once()
            await w.wait()

    asyncio.run(go())
    assert len(pages) == 1


def test_a_watch_cut_off_by_a_restart_is_taken_over(prod, clock, pages):
    async def go():
        reached = asyncio.Event()

        async def stuck():
            reached.set()
            await asyncio.sleep(3600)

        promo = await approve(fix("rollback_deployment", image="app:broken"))
        first = watcher(prod)
        clock.at_20s = stuck
        await first.check_once()
        await reached.wait()
        await first.stop()
        assert store.get_promotion(promo.id).status == PromotionStatus.APPLIED
        second = watcher(prod)
        assert await second.check_once() == [promo.id]
        await second.wait()
        return promo.id

    promo_id = asyncio.run(go())
    assert store.get_promotion(promo_id).status == PromotionStatus.ROLLED_BACK


def test_old_and_finished_promotions_are_left_alone(prod):
    """Switching an existing install to real clusters must not undo last month's fixes."""
    old = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    now = now_iso()
    for p in store.list_promotions():
        store.update_promotion(p.model_copy(update={"applied_at": old}))
    for pid, at, status, of in (
        ("p-old", old, "applied", None),
        ("p-failed", now, "failed", None),
        ("p-undone", now, "rolled_back", None),
        ("p-undo", now, "applied", "p-undone"),
    ):
        store.add_promotion(
            Promotion(id=pid, decisionId="dec-001", appliedAt=at, status=status, rollbackOf=of)
        )
    assert asyncio.run(watcher(prod).check_once()) == []
