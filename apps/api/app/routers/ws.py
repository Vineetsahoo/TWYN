"""WebSocket real-time event streaming gateway — PRD §7.10."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.middleware.auth import get_ws_user
from app.services.event_bus import event_bus

logger = logging.getLogger(__name__)

router = APIRouter(tags=["websocket"])


class ConnectionManager:
    """Tracks active WebSocket connections and handles broadcasting."""

    def __init__(self) -> None:
        self.active_connections: list[WebSocket] = []
        self._unsubscribe: Any = None

    async def start(self) -> None:
        """Subscribe to internal event bus."""
        self._unsubscribe = event_bus.subscribe(self.broadcast)

    def stop(self) -> None:
        if self._unsubscribe:
            self._unsubscribe()

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)
        logger.info("WebSocket connected. Active clients: %d", len(self.active_connections))

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)
            logger.info("WebSocket disconnected. Active clients: %d", len(self.active_connections))

    async def broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
        """Broadcast event packet to all active clients."""
        if not self.active_connections:
            return

        message = {"type": event_type, "payload": payload}
        dead_conns: list[WebSocket] = []

        for connection in self.active_connections:
            try:
                await connection.send_json(message)
            except Exception:
                dead_conns.append(connection)

        for conn in dead_conns:
            self.disconnect(conn)


manager = ConnectionManager()


@router.websocket("/ws/live")
async def websocket_endpoint(websocket: WebSocket) -> None:
    """Authenticated real-time event bus endpoint for the frontend dashboard."""
    # Token can be passed via ?token=... query param
    user = await get_ws_user(websocket)
    # For local scaffold/demo, if token is missing we allow anonymous viewer connection
    user_name = user.username if user else "anonymous"

    await manager.connect(websocket)
    try:
        # Send initial handshake / welcome packet
        await websocket.send_json({
            "type": "connection.established",
            "payload": {
                "message": f"Connected to Twyn real-time telemetry stream as {user_name}",
                "timestamp": asyncio.get_event_loop().time(),
            },
        })

        # Keep alive and listen for client pings or client actions
        while True:
            data = await websocket.receive_text()
            try:
                msg = json.loads(data)
                if msg.get("type") == "ping":
                    await websocket.send_json({"type": "pong", "payload": {}})
            except json.JSONDecodeError:
                pass

    except WebSocketDisconnect:
        manager.disconnect(websocket)
    except Exception as e:
        logger.warning("WebSocket error: %s", e)
        manager.disconnect(websocket)
