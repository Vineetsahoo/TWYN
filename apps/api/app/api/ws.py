"""WebSocket live feed — PRD §7.10.

Connect to ``/ws/live`` with the access token as a subprotocol pair,
``new WebSocket(url, ["twyn.bearer", token])``, which keeps it out of URLs and access logs.
``?token=<access token>`` also works for simple clients. Without a valid, unrevoked token the socket
is closed with code 4401. Each client only receives events about clusters it may see, and
its socket is closed when that session logs out (on any replica, through the event bus).
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.api.deps import can_see_cluster, cluster_of_event, user_from_token
from app.core.events import event_bus
from app.core.security import token_id
from app.models.auth import User

logger = logging.getLogger(__name__)

router = APIRouter(tags=["websocket"])

UNAUTHORIZED = 4401
BEARER_PROTOCOL = "twyn.bearer"
SESSION_REVOKED = "session.revoked"  # internal: never forwarded to clients


@dataclass(eq=False)
class Client:
    socket: WebSocket
    user: User
    jti: Optional[str]


class ConnectionManager:
    def __init__(self) -> None:
        self.clients: list[Client] = []
        self._unsubscribe: Any = None

    @property
    def active_connections(self) -> list[WebSocket]:
        return [c.socket for c in self.clients]

    async def start(self) -> None:
        self._unsubscribe = event_bus.subscribe(self.broadcast)

    def stop(self) -> None:
        if self._unsubscribe:
            self._unsubscribe()
            self._unsubscribe = None

    def add(self, client: Client) -> None:
        self.clients.append(client)
        logger.info("WebSocket connected (%s). Active: %d", client.user.username, len(self.clients))

    def disconnect(self, socket: WebSocket) -> None:
        self.clients = [c for c in self.clients if c.socket is not socket]

    async def broadcast(self, event_type: str, payload: dict[str, Any]) -> None:
        if event_type == SESSION_REVOKED:
            for c in [c for c in self.clients if c.jti and c.jti == payload.get("jti")]:
                self.disconnect(c.socket)
                try:
                    await c.socket.close(code=UNAUTHORIZED, reason="Session ended")
                except Exception:
                    pass
            return
        if not self.clients:
            return
        cluster = cluster_of_event(payload)
        message = {"type": event_type, "payload": payload}
        for c in list(self.clients):
            if cluster is not None and not can_see_cluster(c.user, cluster):
                continue
            try:
                await c.socket.send_json(message)
            except Exception:
                self.disconnect(c.socket)


manager = ConnectionManager()


@router.websocket("/ws/live")
async def websocket_endpoint(websocket: WebSocket) -> None:
    offered = [p.strip() for p in websocket.headers.get("sec-websocket-protocol", "").split(",")]
    if BEARER_PROTOCOL in offered and offered.index(BEARER_PROTOCOL) + 1 < len(offered):
        token = offered[offered.index(BEARER_PROTOCOL) + 1]
        await websocket.accept(subprotocol=BEARER_PROTOCOL)
    else:
        token = websocket.query_params.get("token") or ""
        await websocket.accept()
    try:
        user = user_from_token(token)
        jti, _ = token_id(token)
    except Exception:
        await websocket.close(code=UNAUTHORIZED, reason="Sign in required")
        return

    client = Client(websocket, user, jti)
    manager.add(client)
    try:
        await websocket.send_json(
            {
                "type": "connection.established",
                "payload": {
                    "message": f"Connected to Twyn real-time telemetry stream as {user.username}",
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "bus": event_bus.backend,
                },
            }
        )
        while True:
            data = await websocket.receive_text()
            try:
                if json.loads(data).get("type") == "ping":
                    await websocket.send_json({"type": "pong", "payload": {}})
            except (json.JSONDecodeError, AttributeError):
                pass
    except WebSocketDisconnect:
        pass
    except Exception as e:
        logger.warning("WebSocket error: %s", e)
    finally:
        manager.disconnect(websocket)
