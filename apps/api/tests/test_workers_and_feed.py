"""Background workers, the live feed's scoping, policy, audit export and session tokens."""

from __future__ import annotations

import asyncio
import csv
import io
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import HTTPException

from app.api.deps import cluster_of_event
from app.api.ws import Client, ConnectionManager
from app.core import security
from app.core.events import EventBus, event_bus
from app.db import seed
from app.db.store import store
from app.models.auth import User
from app.models.incident import IncidentStatus
from app.services import simulator as sim
from app.services import sla_worker
from app.services.trust_scorer import compute_tfs, normalize_freshness
from app.twin.contracts import FidelityInputs, UnknownClusterError
from tests.utils import auth, client, get_token


@pytest.fixture
def events():
    got = []

    async def sub(kind, payload):
        got.append((kind, payload))

    stop = event_bus.subscribe(sub)
    yield got
    stop()


# ── Trust score ──


@pytest.mark.parametrize("lag,score", [(-5, 1), (0, 1), (900, 0.75), (3600, 0), (10**9, 0)])
def test_freshness_falls_to_zero_over_an_hour(lag, score):
    assert normalize_freshness(lag) == score


def test_tfs_is_the_weighted_sum():
    w = store.get_policy().weights
    assert compute_tfs(1, 1, 0, 1, w) == 1
    assert compute_tfs(0.9, 0.8, 1800, 0.5, w) == pytest.approx(0.27 + 0.24 + 0.10 + 0.10)


# ── Simulator (still the source of incidents until Person 1's agent lands) ──


def test_simulator_turns_a_new_incident_into_a_proposal(events):
    for i in store.all_incidents():
        if i.status == IncidentStatus.DIAGNOSING:
            i.status = IncidentStatus.RESOLVED
            store.update_incident(i)
    body = {"service": "svc", "cluster": "prod-eu-1"}
    iid = client.post("/api/v1/incidents", json=body, headers=auth()).json()["id"]
    asyncio.run(sim.LifecycleSimulator()._advance_diagnosing_incidents("2026-01-01T00:00:00Z"))
    inc = store.get_incident(iid)
    assert inc.status == IncidentStatus.PROPOSAL_READY
    p = store.get_proposal(inc.diagnosis.proposal_id)
    assert p.incident_id == iid and p.action_payload["deployment"] == "svc"
    assert [k for k, _ in events] == ["incident.created", "diagnosis.step", "incident.updated"]


def test_tfs_loop_scores_what_the_twin_measured(monkeypatch, events):
    class Source:
        async def sample(self):
            return FidelityInputs(1.0, 0.5, 1800.0, 1.0)

    monkeypatch.setattr(sim, "get_fidelity_source", Source)
    asyncio.run(sim.LifecycleSimulator()._simulate_tfs_jitter("2999-01-01T00:00:00+00:00"))
    assert store.get_latest_tfs().tfs == pytest.approx(0.3 + 0.15 + 0.1 + 0.2)
    assert events[0][0] == "twin.tfs_updated"


def test_workers_start_and_stop_cleanly():
    async def run():
        for w in (sim.LifecycleSimulator(), sla_worker.SlaWorker()):
            w.start()
            task = w._task
            w.start()
            assert w._task is task, "starting twice must not run two loops"
            await asyncio.sleep(0)
            w.stop()
            await asyncio.gather(task, return_exceptions=True)
            assert task.done() and w._task is None

    asyncio.run(run())


# ── SLA paging ──


def test_only_escalations_past_the_sla_are_overdue():
    d = store.get_decision("dec-002")
    at = datetime.fromisoformat(d.decided_at)
    sla = store.get_policy().escalation_sla_minutes

    def overdue(m):
        return "dec-002" in {  # noqa: E731
            x.id for x, _ in sla_worker.overdue_escalations(at + timedelta(minutes=m))
        }

    assert not overdue(sla - 1) and overdue(sla)


@pytest.mark.parametrize("answers,ok,tries", [([500, 200], True, 2), ([500, 500, 500], False, 3)])
def test_the_pager_retries(monkeypatch, answers, ok, tries):
    real, left = httpx.AsyncClient, list(answers)
    transport = httpx.MockTransport(lambda r: httpx.Response(left.pop(0)))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **k: real(transport=transport, **k))

    async def no_wait(s):
        pass

    monkeypatch.setattr(sla_worker.asyncio, "sleep", no_wait)
    assert asyncio.run(sla_worker.send_page({"text": "x"}, "https://hook.example")) is ok
    assert len(answers) - len(left) == tries


# ── Event bus and live feed ──


def test_one_bad_subscriber_does_not_stop_the_others():
    async def run():
        bus, got = EventBus(), []

        async def bad(k, p):
            raise RuntimeError

        async def good(k, p):
            got.append(k)

        bus.subscribe(bad)
        stop = bus.subscribe(good)
        await bus.publish("a", {})
        await bus.publish("b", {})
        stop()
        await bus.publish("c", {})
        return got

    assert asyncio.run(run()) == ["a", "b"]


@pytest.mark.parametrize(
    "payload,cluster",
    [
        ({"cluster": "c"}, "c"),
        ({"incidentId": "inc-002"}, "prod-eu-1"),
        ({"id": "inc-002"}, "prod-eu-1"),
        ({"proposalId": "prop-002"}, "prod-eu-1"),
        ({"decisionId": "dec-002"}, "prod-eu-1"),
        ({"tfs": 0.9}, None),
        ({"incidentId": "gone"}, None),
        ("not a dict", None),
    ],
)
def test_cluster_of_event(payload, cluster):
    assert cluster_of_event(payload) == cluster


class Socket:
    def __init__(self, dead=False):
        self.got, self.closed, self.dead = [], None, dead

    async def send_json(self, m):
        if self.dead:
            raise RuntimeError
        self.got.append(m["type"])

    async def close(self, code, reason):
        self.closed = code


def test_the_feed_is_scoped_drops_dead_sockets_and_ends_sessions():
    user = lambda *c: User(id="u", username="u", displayName="U", role="viewer", clusters=c)  # noqa: E731
    eu, us, everything, dead = Socket(), Socket(), Socket(), Socket(dead=True)
    m = ConnectionManager()
    m.add(Client(eu, user("prod-eu-1"), "jti-eu"))
    m.add(Client(us, user("prod-us-1"), "jti-us"))
    m.add(Client(everything, user("*"), "jti-all"))
    m.add(Client(dead, user("*"), "jti-dead"))

    async def run():
        await m.broadcast("incident.updated", {"incidentId": "inc-002"})
        await m.broadcast("policy.updated", {})
        await m.broadcast("session.revoked", {"jti": "jti-eu"})

    asyncio.run(run())
    assert eu.got == ["incident.updated", "policy.updated"]
    assert us.got == ["policy.updated"], "nothing about other clusters"
    assert everything.got == eu.got, "revocations are never forwarded"
    assert eu.closed == 4401 and us.closed is None
    assert m.active_connections == [us, everything]


def test_websocket_answers_ping_and_ignores_noise():
    with client.websocket_connect(f"/ws/live?token={get_token('viewer')}") as ws:
        ws.receive_json()
        for noise in ("not json", "[]", '"x"'):
            ws.send_text(noise)
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"


# ── Tokens and passwords ──


def test_passwords():
    right = uuid.uuid4().hex  # made up on each run, so scanners don't mistake it for a real one
    h = security.hash_password(right)
    assert security.verify_password(right, h) and not security.verify_password(right[::-1], h)
    assert h != security.hash_password(right), "salted"
    for broken in (None, "", "plain", "bcrypt$1$2$3$4$5", "scrypt$x$8$1$a$b"):
        assert not security.verify_password(right, broken)


@pytest.mark.parametrize("change", ["expired", "other-key", "none-alg"])
def test_bad_tokens_are_refused(monkeypatch, change):
    user = store.get_user_by_username("admin")
    if change == "expired":
        monkeypatch.setattr(security.settings, "TOKEN_EXPIRE_MINUTES", -1)
        token = security.create_access_token(user)
    elif change == "other-key":
        monkeypatch.setattr(security.settings, "SECRET_KEY", "k" * 40)
        token = security.create_access_token(user)
        monkeypatch.undo()
    else:
        import base64
        import json

        part = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()  # noqa: E731
        claims = {"sub": user.id, "username": "admin", "role": "admin", "jti": "x"}
        token = f"{part({'alg': 'none', 'typ': 'JWT'})}.{part({**claims, 'exp': 4102444800})}."
    with pytest.raises(HTTPException) as e:
        security.decode_token(token)
    assert e.value.status_code == 401


def test_a_deleted_or_demoted_user_loses_access_at_once():
    h = auth("admin")
    store.add_user(store.get_user_by_username("admin").model_copy(update={"role": "viewer"}))
    body = {"tfsThreshold": 0.1}
    assert client.put("/api/v1/policies/tfs-threshold", json=body, headers=h).status_code == 403


# ── Policy and audit ──


def test_every_policy_change_is_versioned_and_audited(events):
    h, w = auth("admin"), {"traffic": 0.4, "configParity": 0.3, "dataFreshness": 0.2}
    calls = [
        ("tfs-threshold", {"tfsThreshold": 0.9}),
        ("weights", {"weights": {**w, "stability": 0.1}}),
        ("escalation-rules", {"escalationSlaMinutes": 5, "nonTwinnableActionTypes": ["scale"]}),
    ]
    for path, body in calls:
        assert client.put(f"/api/v1/policies/{path}", json=body, headers=h).status_code == 200
    p = client.get("/api/v1/policies", headers=h).json()
    assert p["tfsThreshold"] == 0.9 and p["weights"]["traffic"] == 0.4
    assert (p["escalationSlaMinutes"], p["nonTwinnableActionTypes"]) == (5, ["scale"])
    history = client.get("/api/v1/policies/history", headers=h).json()
    assert [v["version"] for v in history] == [1, 2, 3, 4]
    last = store.all_audit_entries("policy_change")[0]
    assert last.before["escalationSlaMinutes"] == 15 and last.after["escalationSlaMinutes"] == 5
    assert [k for k, _ in events] == ["policy.updated"] * 3


@pytest.mark.parametrize(
    "path,body",
    [
        ("tfs-threshold", {"tfsThreshold": 1.01}),
        ("tfs-threshold", {"tfsThreshold": -0.1}),
        ("escalation-rules", {"escalationSlaMinutes": 0}),
        ("escalation-rules", {"escalationSlaMinutes": 1441}),
        ("weights", {"weights": {"traffic": 2, "configParity": 0, "dataFreshness": 0}}),
    ],
)
def test_out_of_range_policy_is_refused(path, body):
    assert client.put(f"/api/v1/policies/{path}", json=body, headers=auth()).status_code == 422
    assert len(store.get_policy_history()) == 1


def test_audit_export_and_detail():
    h = auth("viewer")
    rows = client.get("/api/v1/audit-log/export?entityType=decision", headers=h).json()
    assert rows and {r["entityType"] for r in rows} == {"decision"}
    text = client.get("/api/v1/audit-log/export?format=CSV&entityType=decision", headers=h).text
    assert [r["id"] for r in csv.DictReader(io.StringIO(text))] == [r["id"] for r in rows]
    assert client.get(f"/api/v1/audit-log/{rows[0]['id']}", headers=h).json() == rows[0]


# ── Failures the twin can cause ──


def test_a_failed_resync_is_a_503_and_records_no_score(monkeypatch):
    from app.api.v1 import twin

    class Down:
        async def resync(self):
            raise ConnectionError("no route")

    before = store.get_latest_tfs()
    monkeypatch.setattr(twin, "get_fidelity_source", Down)
    assert client.post("/api/v1/twin/resync", headers=auth("approver")).status_code == 503
    assert store.get_latest_tfs() == before


@pytest.mark.parametrize("error,code", [(ConnectionError(), 503), (UnknownClusterError("x"), 404)])
def test_cluster_api_errors(monkeypatch, error, code):
    from app.twin.fake import FakeClusterReader

    async def boom(self, cluster):
        raise error

    monkeypatch.setattr(FakeClusterReader, "list_nodes", boom)
    assert client.get("/api/v1/clusters/prod-eu-1/nodes", headers=auth()).status_code == code


# ── Seeding and probes ──


def test_seeding_never_happens_in_production(monkeypatch):
    monkeypatch.setattr(seed.settings, "ENV", "production")
    with pytest.raises(RuntimeError):
        seed.seed_all()
    monkeypatch.setattr(seed.settings, "SEED_DEMO", False)
    assert seed.seed_if_empty() is False
    assert store.count_users() == 3


def test_seed_if_empty_keeps_existing_data():
    body = {"service": "mine", "cluster": "prod-eu-1"}
    assert client.post("/api/v1/incidents", json=body, headers=auth()).status_code == 201
    assert seed.seed_if_empty() is False
    assert any(i.service == "mine" for i in store.all_incidents())


def test_readiness_names_what_is_wrong(monkeypatch):
    assert client.get("/readyz").json()["status"] == "ready"
    monkeypatch.setattr(store.target, "ping", lambda: False)
    assert client.get("/readyz").json()["reason"] == "database_unreachable"


def test_the_clock_is_utc():
    from app.services.audit import now_iso

    assert datetime.fromisoformat(now_iso()).utcoffset() == timezone.utc.utcoffset(None)
