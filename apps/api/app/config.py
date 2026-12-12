"""Application configuration loaded from environment variables."""

from __future__ import annotations

import json
from functools import lru_cache
from typing import Annotated

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


def _parse_str_list(value: object) -> list[str]:
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return []
        if stripped.startswith("["):
            parsed = json.loads(stripped)
            if isinstance(parsed, list):
                return [str(item).strip() for item in parsed if str(item).strip()]
        return [item.strip() for item in stripped.split(",") if item.strip()]
    raise ValueError("Expected a list of strings or a comma-separated string")


class Settings(BaseSettings):
    """Runtime settings for the CanvasFlow API service."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "canvasflow-api"
    app_version: str = "0.1.0"
    environment: str = "development"

    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:3000", "http://127.0.0.1:3000"]
    )

    clerk_jwks_url: str | None = None
    clerk_jwt_key: str | None = None
    clerk_issuer: str | None = None
    clerk_authorized_parties: Annotated[list[str], NoDecode] = Field(default_factory=list)

    openrouter_api_key: str | None = None
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_app_url: str = "http://localhost:3000"
    openrouter_app_title: str = "CanvasFlow"
    openrouter_timeout_seconds: float = 60.0
    openrouter_max_retries: int = 1
    openrouter_router_model: str = "google/gemini-2.0-flash-001"
    openrouter_fast_model: str = "openai/gpt-4o-mini"
    openrouter_reasoning_model: str = "anthropic/claude-3.7-sonnet"
    openrouter_enable_llm_routing: bool = True

    r2_account_id: str | None = None
    r2_access_key_id: str | None = None
    r2_secret_access_key: str | None = None
    r2_bucket_name: str | None = None
    r2_endpoint_url: str | None = None
    r2_region: str = "auto"
    r2_presign_ttl_seconds: int = 900
    r2_max_upload_bytes: int = 5 * 1024 * 1024

    session_db_backend: str = "auto"
    sqlite_db_path: str = ".data/canvasflow.db"
    d1_account_id: str | None = None
    d1_database_id: str | None = None
    d1_api_token: str | None = None
    d1_base_url: str = "https://api.cloudflare.com/client/v4"

    public_paths: tuple[str, ...] = ("/health", "/docs", "/openapi.json", "/redoc")

    @field_validator("cors_origins", "clerk_authorized_parties", mode="before")
    @classmethod
    def _validate_string_lists(cls, value: object) -> list[str]:
        return _parse_str_list(value)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
