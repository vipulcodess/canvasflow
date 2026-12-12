"""FastAPI endpoints for D1/SQLite workspace session persistence."""

from __future__ import annotations

from collections.abc import Sequence
from typing import NoReturn

from canvasflow_schemas import UIComponent
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import Field

from app.auth import ClerkAuthContext, get_current_auth
from app.db import (
    BaseSQLSessionStore,
    SessionAttachment,
    SessionScope,
    SessionStoreError,
    SessionTurnRecord,
    WorkspaceSessionDetail,
    WorkspaceSessionSummary,
)
from app.db.models import SessionBaseModel
from app.storage import R2Error, assert_tenant_object_key

router = APIRouter(prefix="/api/sessions", tags=["sessions"])


class CreateSessionRequest(SessionBaseModel):
    """Request payload for POST /api/sessions."""

    title: str | None = Field(default=None, max_length=120)
    workspace_id: str | None = Field(default=None, max_length=64)
    selected_model: str | None = Field(default=None, max_length=128)
    require_structured_ui: bool = True
    attachments: list[SessionAttachment] = Field(default_factory=list, max_length=20)


class UpdateSessionRequest(SessionBaseModel):
    """Request payload for PATCH /api/sessions/{session_id}."""

    title: str | None = Field(default=None, max_length=120)
    selected_model: str | None = Field(default=None, max_length=128)
    require_structured_ui: bool | None = None
    attachments: list[SessionAttachment] | None = Field(default=None, max_length=20)
    turns: list[SessionTurnRecord] | None = Field(default=None, max_length=500)
    components: list[UIComponent] | None = Field(default=None, max_length=200)


class SessionListResponse(SessionBaseModel):
    """Response payload for GET /api/sessions."""

    tenant_id: str
    org_id: str | None = None
    user_id: str
    backend: str
    sessions: list[WorkspaceSessionSummary]


class DeleteSessionResponse(SessionBaseModel):
    """Confirmation payload for DELETE /api/sessions/{session_id}."""

    id: str
    deleted: bool = True


def _resolve_scope(auth: ClerkAuthContext) -> SessionScope:
    return SessionScope(user_id=auth.user_id, org_id=auth.org_id)


def get_session_store(request: Request) -> BaseSQLSessionStore:
    """Resolve the application-scoped session store from app.state."""
    store = getattr(request.app.state, "session_store", None)
    if not isinstance(store, BaseSQLSessionStore):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Workspace session store is not initialized",
        )
    return store


def _raise_http_from_store(exc: SessionStoreError) -> NoReturn:
    raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


def _validate_attachment_keys(
    attachments: Sequence[SessionAttachment], tenant_id: str
) -> None:
    for item in attachments:
        if item.key:
            try:
                assert_tenant_object_key(item.key, tenant_id)
            except R2Error as exc:
                raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@router.get("", response_model=SessionListResponse)
async def list_sessions(
    workspace_id: str | None = Query(default=None, alias="workspaceId", max_length=64),
    limit: int = Query(default=50, ge=1, le=200),
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    store: BaseSQLSessionStore = Depends(get_session_store),  # noqa: B008
) -> SessionListResponse:
    """List workspace sessions scoped by the authenticated Clerk org_id or user_id."""
    scope = _resolve_scope(auth)
    try:
        sessions = await store.list_sessions(scope, workspace_id=workspace_id, limit=limit)
    except SessionStoreError as exc:
        _raise_http_from_store(exc)

    return SessionListResponse(
        tenant_id=scope.tenant_id,
        org_id=scope.org_id,
        user_id=scope.user_id,
        backend=store.backend_name,
        sessions=sessions,
    )


@router.post(
    "",
    response_model=WorkspaceSessionDetail,
    status_code=status.HTTP_201_CREATED,
)
async def create_session(
    payload: CreateSessionRequest,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    store: BaseSQLSessionStore = Depends(get_session_store),  # noqa: B008
) -> WorkspaceSessionDetail:
    """Create a new workspace session scoped by Clerk org_id or user_id."""
    scope = _resolve_scope(auth)
    _validate_attachment_keys(payload.attachments, scope.tenant_id)
    try:
        return await store.create_session(
            scope,
            title=payload.title,
            workspace_id=payload.workspace_id,
            selected_model=payload.selected_model,
            require_structured_ui=payload.require_structured_ui,
            attachments=payload.attachments,
        )
    except SessionStoreError as exc:
        _raise_http_from_store(exc)


@router.get("/{session_id}", response_model=WorkspaceSessionDetail)
async def get_session(
    session_id: str,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    store: BaseSQLSessionStore = Depends(get_session_store),  # noqa: B008
) -> WorkspaceSessionDetail:
    """Fetch a persisted workspace session including turns and OpenUI components."""
    scope = _resolve_scope(auth)
    try:
        detail = await store.get_session(scope, session_id)
    except SessionStoreError as exc:
        _raise_http_from_store(exc)
    if detail is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace session not found",
        )
    return detail


@router.patch("/{session_id}", response_model=WorkspaceSessionDetail)
async def update_session(
    session_id: str,
    payload: UpdateSessionRequest,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    store: BaseSQLSessionStore = Depends(get_session_store),  # noqa: B008
) -> WorkspaceSessionDetail:
    """Update session metadata, attachments, or persisted canvas state."""
    scope = _resolve_scope(auth)
    if payload.attachments is not None:
        _validate_attachment_keys(payload.attachments, scope.tenant_id)
    try:
        detail = await store.update_session(
            scope,
            session_id,
            title=payload.title,
            update_title="title" in payload.model_fields_set,
            selected_model=payload.selected_model,
            update_selected_model="selected_model" in payload.model_fields_set,
            require_structured_ui=payload.require_structured_ui,
            attachments=payload.attachments,
            turns=payload.turns,
            components=payload.components,
        )
    except SessionStoreError as exc:
        _raise_http_from_store(exc)
    if detail is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace session not found",
        )
    return detail


@router.delete("/{session_id}", response_model=DeleteSessionResponse)
async def delete_session(
    session_id: str,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    store: BaseSQLSessionStore = Depends(get_session_store),  # noqa: B008
) -> DeleteSessionResponse:
    """Delete a workspace session scoped by the authenticated Clerk org_id or user_id."""
    scope = _resolve_scope(auth)
    try:
        deleted = await store.delete_session(scope, session_id)
    except SessionStoreError as exc:
        _raise_http_from_store(exc)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace session not found",
        )
    return DeleteSessionResponse(id=session_id, deleted=True)
