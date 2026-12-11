"""In-process event bus for real-time WebSocket broadcasting.

This is the scaffold implementation — will be replaced with Redis pub/sub or
NATS when scaling horizontally.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Callable, Coroutine

logger = logging.getLogger(__name__)


class EventBus:
    """Simple in-process pub/sub for broadcasting events to WebSocket clients."""

    def __init__(self) -> None:
        self._subscribers: list[Callable[[str, dict[str, Any]], Coroutine]] = []

    def subscribe(
        self, callback: Callable[[str, dict[str, Any]], Coroutine]
    ) -> Callable[[], None]:
        """Subscribe to all events. Returns an unsubscribe function."""
        self._subscribers.append(callback)

        def unsubscribe() -> None:
            if callback in self._subscribers:
                self._subscribers.remove(callback)

        return unsubscribe

    async def publish(self, event_type: str, payload: dict[str, Any]) -> None:
        """Publish an event to all subscribers."""
        logger.debug("Event: %s", event_type)
        dead: list[Callable] = []
        for callback in self._subscribers:
            try:
                await callback(event_type, payload)
            except Exception:
                logger.exception("Event subscriber error for %s", event_type)
                dead.append(callback)
        for cb in dead:
            if cb in self._subscribers:
                self._subscribers.remove(cb)


# Singleton
event_bus = EventBus()
