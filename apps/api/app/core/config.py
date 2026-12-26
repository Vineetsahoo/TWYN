"""Application configuration — reads from environment."""

from __future__ import annotations

import os

_DEV_SECRET = "twyn-dev-secret-key-change-in-prod"


def _bool(name: str, default: bool) -> bool:
    v = os.getenv(name)
    return default if v in (None, "") else v.lower() in ("1", "true", "yes", "on")


class Settings:
    ENV: str = os.getenv("TWYN_ENV", "development")
    SECRET_KEY: str = os.getenv("TWYN_SECRET_KEY", _DEV_SECRET)
    CORS_ORIGINS: list[str] = os.getenv("TWYN_CORS_ORIGINS", "http://localhost:5173").split(",")
    LOG_LEVEL: str = os.getenv("TWYN_LOG_LEVEL", "debug")
    TOKEN_EXPIRE_MINUTES: int = int(os.getenv("TWYN_TOKEN_EXPIRE_MINUTES", "60"))

    # Demo data: seeded into an empty store at startup, never when TWYN_ENV=production.
    SEED_DEMO: bool = _bool("TWYN_SEED_DEMO", os.getenv("TWYN_ENV", "development") != "production")
    DEMO_PASSWORD: str = os.getenv("TWYN_DEMO_PASSWORD", "demo-password")

    # Background workers. Tests turn them off; set to false to run the API without them.
    RUN_SIMULATOR: bool = _bool("TWYN_RUN_SIMULATOR", True)
    RUN_SLA_WORKER: bool = _bool("TWYN_RUN_SLA_WORKER", True)
    SLA_CHECK_SECONDS: float = float(os.getenv("TWYN_SLA_CHECK_SECONDS", "30"))
    # Slack incoming-webhook URL, or any URL that accepts a JSON POST.
    PAGER_WEBHOOK_URL: str = os.getenv("TWYN_PAGER_WEBHOOK_URL", "")

    # How long one fix may hold a deployment (dry-run plus promotion) before the lock expires.
    DEPLOYMENT_LOCK_SECONDS: float = float(os.getenv("TWYN_DEPLOYMENT_LOCK_SECONDS", "600"))

    # How long to watch production after a fix before calling it recovered or undoing it.
    # 0 turns that off. Only used when fixes really change a cluster (TWYN_TWIN_BACKEND=kube).
    PROMOTION_WATCH_SECONDS: float = float(os.getenv("TWYN_PROMOTION_WATCH_SECONDS", "120"))

    @property
    def is_production(self) -> bool:
        return self.ENV == "production"


settings = Settings()


def check_production_settings() -> None:
    """Refuse to start in production with development defaults."""
    if not settings.is_production:
        return
    if settings.SECRET_KEY == _DEV_SECRET or len(settings.SECRET_KEY) < 32:
        raise RuntimeError("Set TWYN_SECRET_KEY to a random value of 32+ characters in production")
    if settings.SEED_DEMO:
        raise RuntimeError("TWYN_SEED_DEMO must be off when TWYN_ENV=production")
