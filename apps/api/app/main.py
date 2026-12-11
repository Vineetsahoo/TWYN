"""Twyn API — Verification-gated autonomous remediation platform.

Main application entry point, lifecycle hooks, middleware assembly, and router registration.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
import logging
from typing import AsyncGenerator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.routers import (
    audit,
    auth,
    decisions,
    incidents,
    policies,
    promotions,
    proposals,
    twin,
    ws,
)
from app.routers.metrics import router as metrics_router
from app.routers.ws import manager as ws_manager
from app.seed import seed_all
from app.services.simulator import simulator

logging.basicConfig(
    level=getattr(logging, settings.LOG_LEVEL.upper(), logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("twyn")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Application startup and shutdown orchestration."""
    logger.info("Initializing Twyn Control Plane...")

    # 1. Seed demo data into store
    seed_all()

    # 2. Start WebSocket manager listening to event bus
    await ws_manager.start()

    # 3. Start background incident lifecycle simulator
    simulator.start()

    logger.info("Twyn Control Plane is operational and listening.")
    yield

    # Teardown
    logger.info("Shutting down Twyn Control Plane...")
    simulator.stop()
    ws_manager.stop()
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
api_v1_prefix = "/api/v1"
app.include_router(auth.router, prefix=api_v1_prefix)
app.include_router(incidents.router, prefix=api_v1_prefix)
app.include_router(proposals.router, prefix=api_v1_prefix)
app.include_router(twin.router, prefix=api_v1_prefix)
app.include_router(decisions.router, prefix=api_v1_prefix)
app.include_router(promotions.router, prefix=api_v1_prefix)
app.include_router(audit.router, prefix=api_v1_prefix)
app.include_router(policies.router, prefix=api_v1_prefix)
app.include_router(metrics_router, prefix=api_v1_prefix)

# Mount unauthenticated probes at root as well for standard K8s setups
app.include_router(metrics_router)

# Mount WebSocket router
app.include_router(ws.router)
