"""Turn service-level refusals into HTTP errors."""

from __future__ import annotations

from fastapi import HTTPException

from app.services.promotion import PromotionRefused


def http_error(e: PromotionRefused) -> HTTPException:
    return HTTPException(status_code=e.status_code, detail=e.detail)
