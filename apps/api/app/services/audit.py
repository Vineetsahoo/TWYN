"""One way to write audit entries, so every caller gets the same ids and timestamps."""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Optional, Union

from app.db.base import AuditWriteError
from app.db.store import store
from app.models.audit import AuditActor, AuditEntityType, AuditEntry
from app.models.auth import User

logger = logging.getLogger(__name__)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def actor_of(user: Optional[User]) -> Union[str, AuditActor]:
    return AuditActor(userId=user.id) if user else "system"


def write_audit(
    entity_type: AuditEntityType,
    entity_id: str,
    action: str,
    actor: Union[str, AuditActor, User, None] = "system",
    before: Optional[dict[str, Any]] = None,
    after: Optional[dict[str, Any]] = None,
    timestamp: Optional[str] = None,
) -> AuditEntry:
    """Append an audit entry. Raises ``AuditWriteError`` if the store refused it."""
    if isinstance(actor, User) or actor is None:
        actor = actor_of(actor)
    entry = AuditEntry(
        id=f"audit-{uuid.uuid4().hex[:12]}",
        entityType=entity_type,
        entityId=entity_id,
        actor=actor,
        action=action,
        before=before,
        after=after,
        timestamp=timestamp or now_iso(),
    )
    store.add_audit_entry(entry)
    return entry


def try_write_audit(*args: Any, **kwargs: Any) -> Optional[AuditEntry]:
    """Like ``write_audit`` but logs instead of raising; for records after the fact."""
    try:
        return write_audit(*args, **kwargs)
    except AuditWriteError:
        logger.exception("Audit write failed for %s", kwargs.get("action") or args[2:3])
        return None
