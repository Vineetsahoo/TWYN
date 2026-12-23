"""Event bus for the live feed.

Without Redis, events stay in this process (fine for one API replica and for tests).
With ``TWYN_REDIS_URL`` (or ``REDIS_URL``) set, every publish goes through a Redis pub/sub
channel and each replica relays what it receives to its own WebSocket clients, so the API
can run several copies behind a load balancer.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from typing import Any, Callable, Coroutine, Optional

logger = logging.getLogger(__name__)

Callback = Callable[[str, dict[str, Any]], Coroutine]
CHANNEL = "twyn:events"


def redis_url() -> Optional[str]:
    return os.getenv("TWYN_REDIS_URL") or os.getenv("REDIS_URL") or None


class EventBus:
    def __init__(self) -> None:
        self._subscribers: list[Callback] = []
        self._redis: Any = None
        self._listener: Optional[asyncio.Task] = None
        self.backend = "memory"

    def subscribe(self, callback: Callback) -> Callable[[], None]:
        """Subscribe to all events. Returns an unsubscribe function."""
        self._subscribers.append(callback)

        def unsubscribe() -> None:
            if callback in self._subscribers:
                self._subscribers.remove(callback)

        return unsubscribe

    async def _deliver(self, event_type: str, payload: dict[str, Any]) -> None:
        dead: list[Callback] = []
        for callback in list(self._subscribers):
            try:
                await callback(event_type, payload)
            except Exception:
                logger.exception("Event subscriber error for %s", event_type)
                dead.append(callback)
        for cb in dead:
            if cb in self._subscribers:
                self._subscribers.remove(cb)

    async def publish(self, event_type: str, payload: dict[str, Any]) -> None:
        logger.debug("Event: %s", event_type)
        if self._redis is not None:
            try:
                message = json.dumps({"type": event_type, "payload": payload}, default=str)
                await self._redis.publish(CHANNEL, message)
                return  # our own listener delivers it, like every other replica's
            except Exception:
                logger.exception("Redis publish failed; delivering %s locally only", event_type)
        await self._deliver(event_type, payload)

    # ── Redis transport ──

    async def start(self, url: Optional[str] = None) -> None:
        url = url or redis_url()
        if not url or self._redis is not None:
            return
        import redis.asyncio as aioredis

        client = aioredis.from_url(url, decode_responses=True)
        await client.ping()
        pubsub = client.pubsub()
        await pubsub.subscribe(CHANNEL)
        self._redis = client
        self._listener = asyncio.create_task(self._listen(pubsub))
        self.backend = "redis"
        logger.info("Event bus: Redis pub/sub on %s", CHANNEL)

    async def _listen(self, pubsub: Any) -> None:
        while True:
            try:
                msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                if msg is None:
                    continue
                data = json.loads(msg["data"])
                await self._deliver(data["type"], data.get("payload") or {})
            except asyncio.CancelledError:
                await pubsub.aclose()
                raise
            except Exception:
                logger.exception("Redis listener error")
                await asyncio.sleep(1)

    async def stop(self) -> None:
        if self._listener:
            self._listener.cancel()
            try:
                await self._listener
            except (asyncio.CancelledError, Exception):
                pass
            self._listener = None
        if self._redis is not None:
            await self._redis.aclose()
            self._redis = None
        self.backend = "memory"

    async def ping(self) -> bool:
        if self._redis is None:
            return True
        try:
            return bool(await self._redis.ping())
        except Exception:
            return False


# Singleton
event_bus = EventBus()
