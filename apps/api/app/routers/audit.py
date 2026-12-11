"""Audit log endpoints — PRD §7.7."""

from __future__ import annotations

import csv
import io
import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel

from app.middleware.auth import get_current_user
from app.models.audit import AuditEntry, AuditEntityType
from app.models.auth import User
from app.store import store

router = APIRouter(prefix="/audit-log", tags=["audit"])


class PaginatedAudit(BaseModel):
    items: list[AuditEntry]
    total: int
    page: int
    pageSize: int


@router.get("", response_model=PaginatedAudit)
async def list_audit_entries(
    entityType: Optional[str] = Query(None, description="Filter by entity type (incident, proposal, dry_run, decision, promotion, policy_change)"),
    page: int = Query(1, ge=1),
    pageSize: int = Query(50, ge=1, le=200),
    current_user: User = Depends(get_current_user),
) -> PaginatedAudit:
    """Retrieve paginated, immutable audit log entries."""
    items, total = store.list_audit_entries(
        entity_type=entityType,
        page=page,
        page_size=pageSize,
    )
    return PaginatedAudit(items=items, total=total, page=page, pageSize=pageSize)


@router.get("/export")
async def export_audit_log(
    format: str = Query("json", description="Export format: json or csv"),
    entityType: Optional[str] = Query(None, description="Optional entity filter"),
    current_user: User = Depends(get_current_user),
) -> Response:
    """Export complete audit trail as CSV or JSON for compliance reviews."""
    items, _ = store.list_audit_entries(entity_type=entityType, page=1, page_size=10000)

    if format.lower() == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["id", "entityType", "entityId", "actor", "action", "timestamp"])
        for item in items:
            actor_str = item.actor if isinstance(item.actor, str) else item.actor.user_id
            writer.writerow([
                item.id,
                item.entity_type.value,
                item.entity_id,
                actor_str,
                item.action,
                item.timestamp,
            ])
        csv_data = output.getvalue()
        return Response(
            content=csv_data,
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=twyn_audit_export.csv"},
        )

    # Default JSON export
    data = [item.model_dump(by_alias=True) for item in items]
    return Response(
        content=json.dumps(data, indent=2),
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=twyn_audit_export.json"},
    )


@router.get("/{entry_id}", response_model=AuditEntry)
async def get_audit_entry(
    entry_id: str,
    current_user: User = Depends(get_current_user),
) -> AuditEntry:
    """Retrieve full detail for a single audit entry."""
    entry = store.get_audit_entry(entry_id)
    if not entry:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Audit entry {entry_id} not found",
        )
    return entry
