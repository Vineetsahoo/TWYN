"""Application configuration — reads from environment."""

from __future__ import annotations

import os


class Settings:
    ENV: str = os.getenv("TWYN_ENV", "development")
    SECRET_KEY: str = os.getenv("TWYN_SECRET_KEY", "twyn-dev-secret-key-change-in-prod")
    CORS_ORIGINS: list[str] = os.getenv("TWYN_CORS_ORIGINS", "http://localhost:5173").split(",")
    LOG_LEVEL: str = os.getenv("TWYN_LOG_LEVEL", "debug")
    TOKEN_EXPIRE_MINUTES: int = int(os.getenv("TWYN_TOKEN_EXPIRE_MINUTES", "60"))


settings = Settings()
