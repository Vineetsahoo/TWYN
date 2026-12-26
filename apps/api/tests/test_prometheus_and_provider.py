"""The Prometheus client, choosing the fake or real twin, and configuration guards."""

from __future__ import annotations

import asyncio

import httpx
import pytest

from app.core import config
from app.twin import provider
from app.twin.contracts import HealthSnapshot
from app.twin.fake import FakeClusterReader, FakeDryRunner, FakeFidelitySource
from app.twin.outcome import is_healthy, worst
from app.twin.prometheus import PrometheusClient, cosine_similarity


@pytest.fixture
def prometheus(monkeypatch):
    """A client whose HTTP layer answers with ``reply`` and records the queries it was sent."""
    real, sent = httpx.AsyncClient, []

    def install(reply):
        def handler(request: httpx.Request) -> httpx.Response:
            assert request.url.path == "/api/v1/query"
            sent.append(request.url.params["query"])
            if isinstance(reply, Exception):
                raise reply
            return reply

        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            lambda **k: real(transport=httpx.MockTransport(handler), **k),
        )
        return PrometheusClient("http://prom:9090/"), sent

    return install


def ok(*series):
    result = [{"metric": m, "value": [0, v]} for m, v in series]
    return httpx.Response(200, json={"status": "success", "data": {"result": result}})


def test_scalar_fills_the_query_and_reads_the_value(prometheus):
    prom, sent = prometheus(ok(({}, "0.25")))
    fmt = {"deployment": "api", "namespace": "production"}
    assert asyncio.run(prom.scalar('x{app="$deployment",ns="$namespace"}', fmt)) == 0.25
    assert sent == ['x{app="api",ns="production"}']


def test_vector_is_keyed_by_labels_without_the_metric_name(prometheus):
    prom, _ = prometheus(
        ok(({"__name__": "x", "b": "2", "a": "1"}, "3"), ({"a": "2"}, "NaN"), ({"a": "3"}, "0"))
    )
    assert asyncio.run(prom.vector("x")) == {"a=1,b=2": 3.0, "a=3": 0.0}


@pytest.mark.parametrize(
    "reply",
    [
        ok(),
        ok(({}, "NaN")),
        httpx.Response(500),
        httpx.Response(200, json={"status": "error", "error": "bad query"}),
        httpx.Response(200, text="<html>not json"),
        httpx.ConnectError("refused"),
    ],
    ids=["empty", "nan", "http-500", "query-error", "not-json", "unreachable"],
)
def test_a_failing_prometheus_gives_no_reading_instead_of_raising(prometheus, reply):
    prom, _ = prometheus(reply)
    assert asyncio.run(prom.scalar("x", {})) is None
    assert asyncio.run(prom.vector("x")) == {}


def test_an_unset_query_is_never_sent(prometheus):
    prom, sent = prometheus(ok(({}, "1")))
    assert asyncio.run(prom.scalar(None, {})) is None
    assert sent == []


def test_an_infinite_rate_is_not_similar_traffic():
    # min(1.0, nan) is 1.0 in Python, so this used to score a perfect match.
    assert cosine_similarity({"a": float("inf")}, {"a": 1.0, "b": 9.0}) == 0.0


# ── Outcome rules at their boundaries ──


@pytest.mark.parametrize("rate,healthy", [(None, True), (0.02, True), (0.0201, False)])
def test_two_percent_errors_is_the_limit(rate, healthy):
    assert is_healthy(HealthSnapshot(3, 3, 0, error_rate=rate), 0) is healthy


def test_a_deployment_scaled_to_zero_is_not_healthy():
    assert not is_healthy(HealthSnapshot(0, 0, 0), 0)


def test_the_worst_sample_wins():
    fine, noisy = HealthSnapshot(3, 3, 0), HealthSnapshot(3, 3, 0, error_rate=0.4)
    crash, down = HealthSnapshot(3, 3, 1, crashing_pods=1), HealthSnapshot(3, 1, 0)
    assert worst([fine, noisy]) is noisy
    assert worst([noisy, crash, fine]) is crash
    assert worst([fine, crash, down, noisy]) is down


# ── Provider ──


@pytest.fixture
def fresh_provider():
    cached = (
        provider._kube,
        provider.get_dry_runner,
        provider.get_fidelity_source,
        provider.get_cluster_reader,
    )
    for f in cached:
        f.cache_clear()
    yield
    for f in cached:
        f.cache_clear()


@pytest.mark.parametrize("value", [None, "", "fake", "FAKE"])
def test_the_fake_twin_is_the_default(monkeypatch, fresh_provider, value):
    if value is None:
        monkeypatch.delenv("TWYN_TWIN_BACKEND", raising=False)
    else:
        monkeypatch.setenv("TWYN_TWIN_BACKEND", value)
    assert isinstance(provider.get_dry_runner(), FakeDryRunner)
    assert isinstance(provider.get_fidelity_source(), FakeFidelitySource)
    assert isinstance(provider.get_cluster_reader(), FakeClusterReader)


def test_kube_backend_reads_the_shipped_env_file(monkeypatch, fresh_provider):
    """``infra/kind/twin.env`` must keep configuring the provider it was written for."""
    pytest.importorskip("kubernetes")
    from app.twin.kube import KubeClusterReader, KubeDryRunner, KubeFidelitySource
    from tests.utils import REPO

    for line in (REPO / "infra/kind/twin.env").read_text().splitlines():
        if line and not line.startswith("#"):
            k, v = line.split("=", 1)
            monkeypatch.setenv(k, v.strip("'"))
    runner, src = provider.get_dry_runner(), provider.get_fidelity_source()
    assert isinstance(runner, KubeDryRunner) and isinstance(src, KubeFidelitySource)
    assert isinstance(provider.get_cluster_reader(), KubeClusterReader)
    s = runner.s
    assert (s.prod_context, s.twin_context) == ("kind-twyn-prod", "kind-twyn-twin")
    assert (s.settle_timeout_s, s.observe_window_s, s.sync_before_dry_run) == (120, 20, True)
    # Dry-run health must come from the twin, never from production.
    assert runner.prom.base_url == "http://127.0.0.1:9092"
    assert src.prod_prom.base_url == "http://127.0.0.1:9091"
    # And whether a fix worked is read from production, never from the twin.
    assert provider.get_production_health().prom.base_url == "http://127.0.0.1:9091"
    assert "$deployment" in s.error_rate_query and "http_requests_total" in s.traffic_query
    assert s.data_lag_query is None


# ── Production guards ──


@pytest.mark.parametrize(
    "secret,seed,message",
    [
        (config._DEV_SECRET, False, "TWYN_SECRET_KEY"),
        ("short", False, "TWYN_SECRET_KEY"),
        ("x" * 32, True, "TWYN_SEED_DEMO"),
        ("x" * 32, False, None),
    ],
)
def test_production_refuses_development_defaults(monkeypatch, secret, seed, message):
    monkeypatch.setattr(config.settings, "ENV", "production")
    monkeypatch.setattr(config.settings, "SECRET_KEY", secret)
    monkeypatch.setattr(config.settings, "SEED_DEMO", seed)
    if message:
        with pytest.raises(RuntimeError, match=message):
            config.check_production_settings()
    else:
        config.check_production_settings()


# ── Which applier changes production ──


@pytest.mark.parametrize("value,expected", [("fake", None), ("kube", "KubeProductionApplier")])
def test_only_the_kube_backend_changes_production(monkeypatch, fresh_provider, value, expected):
    pytest.importorskip("kubernetes")
    from fastapi.testclient import TestClient

    from app.main import app
    from app.services import promotion

    monkeypatch.setenv("TWYN_TWIN_BACKEND", value)
    monkeypatch.setattr(promotion, "_applier", promotion.RecordOnlyApplier())
    with TestClient(app):
        assert type(promotion.get_applier()).__name__ == (expected or "RecordOnlyApplier")


@pytest.mark.parametrize(
    "value,seconds,watched", [("fake", 120, False), ("kube", 120, True), ("kube", 0, False)]
)
def test_production_is_watched_only_when_fixes_change_it(
    monkeypatch, fresh_provider, value, seconds, watched
):
    pytest.importorskip("kubernetes")
    from fastapi.testclient import TestClient

    from app import main
    from app.services import promotion

    calls = []

    class Watcher:
        def __init__(self, health):
            calls.append(type(health).__name__)

        def start(self):
            calls.append("start")

        async def stop(self):
            calls.append("stop")

    monkeypatch.setenv("TWYN_TWIN_BACKEND", value)
    monkeypatch.setattr(config.settings, "PROMOTION_WATCH_SECONDS", seconds)
    monkeypatch.setattr(promotion, "_applier", promotion.RecordOnlyApplier())
    monkeypatch.setattr(main, "PromotionWatcher", Watcher)
    with TestClient(main.app):
        pass
    assert calls == (["KubeProductionHealth", "start", "stop"] if watched else [])
