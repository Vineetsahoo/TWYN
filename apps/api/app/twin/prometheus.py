"""Minimal Prometheus HTTP API client for TFS inputs and dry-run health."""

from __future__ import annotations

import logging
import math
from typing import Optional

import httpx

logger = logging.getLogger(__name__)


class PrometheusClient:
    def __init__(self, base_url: str, timeout: float = 5.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    async def _query(self, promql: str) -> list[dict]:
        async with httpx.AsyncClient(timeout=self.timeout) as http:
            r = await http.get(f"{self.base_url}/api/v1/query", params={"query": promql})
            r.raise_for_status()
            body = r.json()
        if body.get("status") != "success":
            raise RuntimeError(body.get("error", "query failed"))
        return body["data"]["result"]

    async def scalar(self, template: Optional[str], fmt: dict[str, str]) -> Optional[float]:
        """First value of an instant query, or None if unset, empty or failing."""
        if not template:
            return None
        try:
            result = await self._query(fill(template, fmt))
        except Exception as e:
            logger.warning("prometheus query failed (%s): %s", self.base_url, e)
            return None
        if not result:
            return None
        v = float(result[0]["value"][1])
        return None if math.isnan(v) else v

    async def vector(self, promql: str) -> dict[str, float]:
        """Instant vector keyed by its label set; empty on failure."""
        try:
            result = await self._query(promql)
        except Exception as e:
            logger.warning("prometheus query failed (%s): %s", self.base_url, e)
            return {}
        out = {}
        for s in result:
            key = ",".join(f"{k}={v}" for k, v in sorted(s["metric"].items()) if k != "__name__")
            v = float(s["value"][1])
            if not math.isnan(v):
                out[key] = v
        return out


def fill(template: str, values: dict[str, str]) -> str:
    """Put ``$deployment`` style placeholders into a query (PromQL uses braces itself)."""
    for k in sorted(values, key=len, reverse=True):
        template = template.replace(f"${k}", values[k])
    return template


def cosine_similarity(a: dict[str, float], b: dict[str, float]) -> float:
    """How alike two traffic mixes are (1 = same shape, 0 = nothing in common)."""
    keys = set(a) | set(b)
    dot = sum(a.get(k, 0.0) * b.get(k, 0.0) for k in keys)
    na = math.sqrt(sum(v * v for v in a.values()))
    nb = math.sqrt(sum(v * v for v in b.values()))
    if na == 0 or nb == 0 or not (math.isfinite(na) and math.isfinite(nb)):
        return 0.0  # nothing to compare, or an infinite rate: unmeasurable, so not trusted
    return max(0.0, min(1.0, dot / (na * nb)))
