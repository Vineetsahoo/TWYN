"""Twyn API — Verification-gated autonomous remediation platform.

Main application entry point, lifecycle hooks, middleware assembly, and router registration.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
import logging
from typing import AsyncGenerator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import check_production_settings, settings
from app.core.events import event_bus
from app.api import ws
from app.api.v1.metrics import router as metrics_router
from app.api.v1.router import api_router
from app.api.ws import manager as ws_manager
from app.db.seed import seed_if_empty
from app.db.store import init_store
from app.services import promotion, remediation
from app.services.promotion_watch import PromotionWatcher
from app.services.simulator import simulator
from app.services.sla_worker import sla_worker
from app.twin.provider import get_production_applier, get_production_health

logging.basicConfig(
    level=getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("twyn")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Application startup and shutdown orchestration."""
    logger.info("Initializing Twyn Control Plane...")

    check_production_settings()

    # 1. Storage (Postgres when TWYN_DATABASE_URL is set) and demo data in an empty store
    init_store()
    seed_if_empty()
    await remediation.recover_abandoned_dry_runs()

    # What an approved fix does: change the production cluster, or only be recorded
    applier = get_production_applier()
    if applier:
        promotion.set_applier(applier)
        logger.warning("Approved fixes will change the production cluster")

    # 2. Event bus (Redis when TWYN_REDIS_URL is set) and the WebSocket fan-out
    await event_bus.start()
    await ws_manager.start()

    # 3. Background workers
    if settings.RUN_SIMULATOR:
        simulator.start()
    if settings.RUN_SLA_WORKER:
        sla_worker.start()
    health = get_production_health()
    watcher = PromotionWatcher(health) if health and settings.PROMOTION_WATCH_SECONDS > 0 else None
    if watcher:
        watcher.start()

    logger.info("Twyn Control Plane is operational and listening.")
    yield

    # Teardown
    logger.info("Shutting down Twyn Control Plane...")
    simulator.stop()
    sla_worker.stop()
    if watcher:
        await watcher.stop()
    await remediation.wait_for_jobs()
    ws_manager.stop()
    await event_bus.stop()
    logger.info("Shutdown complete.")


app = FastAPI(
    title="Twyn API",
    description="Verification-Gated Autonomous Remediation Platform for Cloud Infrastructure",
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
)

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Root metadata
@app.get("/")
async def root() -> dict[str, str]:
    return {
        "name": "Twyn API",
        "version": "1.0.0",
        "description": "Verification-gated autonomous remediation platform",
        "status": "operational",
        "docs": "/docs",
    }


# Mount all PRD §7 API routers under /api/v1 prefix
app.include_router(api_router, prefix="/api/v1")

# Mount unauthenticated probes at root as well for standard K8s setups
app.include_router(metrics_router)

# Mount WebSocket router
app.include_router(ws.router)
