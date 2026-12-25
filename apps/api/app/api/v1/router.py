"""Aggregates every v1 endpoint module into one router."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import (
    audit,
    auth,
    clusters,
    decisions,
    incidents,
    metrics,
    policies,
    promotions,
    proposals,
    twin,
    users,
)

api_router = APIRouter()
for module in (auth, clusters, incidents, proposals, twin, decisions, promotions, audit, policies, metrics, users):
    api_router.include_router(module.router)
