"""Pydantic models and scoping primitives for workspace session persistence."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from canvasflow_schemas import TelemetryPayload, UIComponent
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

_WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
DEFAULT_SESSION_TITLE = "Untitled Session"


class SessionBaseModel(BaseModel):
    """Base Pydantic model configured for camelCase JSON serialization."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        serialize_by_alias=True,
        extra="forbid",
    )


class SessionStoreError(Exception):
    """Base exception raised by workspace session persistence operations."""

    def __init__(
        self,
        detail: str,
        *,
        status_code: int = 500,
        code: str = "SESSION_STORE_ERROR",
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        self.code = code


class SessionConfigError(SessionStoreError):
    """Raised when D1/SQLite persistence settings are invalid or incomplete."""

    def __init__(self, detail: str = "Session database is not configured") -> None:
        super().__init__(detail, status_code=503, code="SESSION_DB_NOT_CONFIGURED")


class SessionValidationError(SessionStoreError):
    """Raised when session identifiers or payloads fail validation."""

    def __init__(self, detail: str, *, status_code: int = 400) -> None:
        super().__init__(detail, status_code=status_code, code="SESSION_VALIDATION_ERROR")


class SessionUpstreamError(SessionStoreError):
    """Raised when Cloudflare D1 returns an HTTP or query error."""

    def __init__(self, detail: str, *, status_code: int = 502) -> None:
        super().__init__(detail, status_code=status_code, code="SESSION_D1_ERROR")


@dataclass(frozen=True)
class SessionScope:
    """Tenant scope derived from authenticated Clerk JWT claims."""

    user_id: str
    org_id: str | None = None

    @property
    def tenant_id(self) -> str:
        """Return the active Clerk org_id when in an organization, else user_id."""
        return self.org_id or self.user_id

    def sql_predicate(self, table_alias: str = "") -> tuple[str, list[str]]:
        """Build a parameterized SQL WHERE fragment enforcing strict org/user isolation."""
        prefix = f"{table_alias}." if table_alias else ""
        if self.org_id is not None:
            return f"{prefix}org_id = ?", [self.org_id]
        return f"{prefix}org_id IS NULL AND {prefix}user_id = ?", [self.user_id]


def normalize_workspace_id(workspace_id: str | None) -> str:
    """Validate and normalize an optional workspace identifier."""
    if workspace_id is None or not workspace_id.strip():
        return "default"
    candidate = workspace_id.strip()
    if not _WORKSPACE_ID_RE.fullmatch(candidate):
        raise SessionValidationError(
            "Invalid workspaceId; use 1-64 alphanumeric, underscore, or hyphen characters"
        )
    return candidate


def validate_session_id(session_id: str) -> str:
    """Validate a workspace session identifier."""
    candidate = session_id.strip()
    if not _SESSION_ID_RE.fullmatch(candidate):
        raise SessionValidationError(
            "Invalid sessionId; use 1-64 alphanumeric, underscore, or hyphen characters"
        )
    return candidate


def derive_session_title(prompt: str, max_length: int = 60) -> str:
    """Derive a concise session title from an initial user prompt."""
    collapsed = " ".join(prompt.split()).strip()
    if not collapsed:
        return DEFAULT_SESSION_TITLE
    if len(collapsed) <= max_length:
        return collapsed
    return f"{collapsed[: max_length - 3].rstrip()}..."


class SessionAttachment(SessionBaseModel):
    """Attached workspace R2 context file metadata stored with a session."""

    id: str = Field(min_length=1, max_length=128)
    key: str | None = Field(default=None, max_length=512)
    filename: str = Field(min_length=1, max_length=255)
    extension: str = Field(min_length=1, max_length=32)
    size_bytes: int = Field(ge=0)
    download_url: str | None = Field(default=None, max_length=2048)
    preview: str | None = None


class SessionTurnRecord(SessionBaseModel):
    """A persisted conversation turn within a workspace session."""

    id: str = Field(min_length=1, max_length=128)
    role: Literal["system", "user", "assistant", "tool"]
    content: str = ""
    component_ids: list[str] = Field(default_factory=list)
    error: str | None = None
    telemetry: TelemetryPayload | None = None
    created_at: datetime | None = None


class WorkspaceSessionSummary(SessionBaseModel):
    """Summary metadata for a persisted workspace session."""

    id: str
    title: str
    workspace_id: str
    tenant_id: str
    org_id: str | None = None
    user_id: str
    selected_model: str | None = None
    require_structured_ui: bool = True
    message_count: int = 0
    component_count: int = 0
    attachment_count: int = 0
    last_model: str | None = None
    created_at: datetime
    updated_at: datetime


class WorkspaceSessionDetail(WorkspaceSessionSummary):
    """Full persisted workspace session including turns, components, and attachments."""

    attachments: list[SessionAttachment] = Field(default_factory=list)
    turns: list[SessionTurnRecord] = Field(default_factory=list)
    components: list[UIComponent] = Field(default_factory=list)
