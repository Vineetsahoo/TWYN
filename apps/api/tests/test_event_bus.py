"""Event bus: in-process by default, Redis pub/sub across replicas when configured."""

from __future__ import annotations

import asyncio
import os

import pytest

from app.core.events import EventBus

REDIS = os.getenv("TWYN_TEST_REDIS_URL")


def test_in_process_delivery():
    async def run():
        bus, got = EventBus(), []

        async def sub(t, p):
            got.append((t, p))

        bus.subscribe(sub)
        await bus.publish("x", {"a": 1})
        return got

    assert asyncio.run(run()) == [("x", {"a": 1})]


@pytest.mark.skipif(not REDIS, reason="set TWYN_TEST_REDIS_URL to test Redis")
def test_two_replicas_share_events_through_redis():
    async def run():
        a, b = EventBus(), EventBus()
        await a.start(REDIS)
        await b.start(REDIS)
        got_a, got_b = [], []

        async def sa(t, p):
            got_a.append(t)

        async def sb(t, p):
            got_b.append(t)

        a.subscribe(sa)
        b.subscribe(sb)
        await a.publish("incident.updated", {"incidentId": "inc-1"})
        for _ in range(50):
            if got_a and got_b:
                break
            await asyncio.sleep(0.05)
        await a.stop()
        await b.stop()
        return got_a, got_b

    got_a, got_b = asyncio.run(run())
    assert got_a == ["incident.updated"]  # delivered once, not twice, to the publisher
    assert got_b == ["incident.updated"]  # and to the other replica
