"""FastAPI SSE streaming chat endpoint emitting OpenUI component and text delta events."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import suppress
from pathlib import Path

from canvasflow_schemas import (
    ComponentStreamEvent,
    DoneStreamEvent,
    ErrorStreamEvent,
    StreamEvent,
    TelemetryPayload,
    TelemetryStreamEvent,
    TextDeltaEvent,
    UIComponent,
)
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from app.ai import ChatMessage, ModelRouter, OpenRouterClient, OpenRouterError
from app.auth import ClerkAuthContext, get_current_auth
from app.chat.parser import OpenUIStreamParser
from app.chat.prompts import WorkspaceAttachmentContext, build_chat_messages
from app.config import Settings, get_settings
from app.db import BaseSQLSessionStore, SessionScope, SessionStoreError
from app.storage import R2Client, R2Error, assert_tenant_object_key

_MAX_ATTACHMENT_CHARS = 24_000

router = APIRouter(prefix="/api/chat", tags=["chat"])

SSE_HEADERS: dict[str, str] = {
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


class ChatStreamRequest(BaseModel):
    """Request payload for POST /api/chat/stream."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
    )

    messages: list[ChatMessage] = Field(min_length=1)
    model: str | None = None
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=1, le=32768)
    require_structured_ui: bool = False
    has_attachments: bool = False
    attachment_keys: list[str] = Field(default_factory=list, max_length=10)
    workspace_id: str | None = None
    session_id: str | None = Field(default=None, max_length=64)


def format_sse_event(event: StreamEvent) -> str:
    """Serialize a CanvasFlow StreamEvent as an SSE frame."""
    return f"event: {event.type}\ndata: {event.model_dump_json()}\n\n"


def get_openrouter_client(request: Request) -> OpenRouterClient:
    """Resolve the application-scoped OpenRouterClient from app.state."""
    client = getattr(request.app.state, "openrouter_client", None)
    if not isinstance(client, OpenRouterClient):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="OpenRouter client is not initialized",
        )
    return client


def get_app_settings(request: Request) -> Settings:
    """Resolve application Settings from app.state or environment."""
    settings = getattr(request.app.state, "settings", None)
    if isinstance(settings, Settings):
        return settings
    return get_settings()


def get_model_router(
    openrouter_client: OpenRouterClient = Depends(get_openrouter_client),  # noqa: B008
    settings: Settings = Depends(get_app_settings),  # noqa: B008
) -> ModelRouter:
    """Build a ModelRouter configured from app settings and OpenRouterClient."""
    return ModelRouter.from_settings(openrouter_client, settings)


async def _load_attachment_contexts(
    *,
    request: Request,
    auth: ClerkAuthContext,
    attachment_keys: list[str],
) -> list[WorkspaceAttachmentContext]:
    if not attachment_keys:
        return []

    r2_client = getattr(request.app.state, "r2_client", None)
    if not isinstance(r2_client, R2Client) or not r2_client.is_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cloudflare R2 storage is not configured for attachments",
        )

    tenant_id = auth.org_id or auth.user_id
    contexts: list[WorkspaceAttachmentContext] = []
    for raw_key in attachment_keys:
        try:
            scoped_key = assert_tenant_object_key(raw_key, tenant_id)
            raw_bytes = await r2_client.get_object(scoped_key)
        except R2Error as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

        text = raw_bytes.decode("utf-8", errors="replace")
        if len(text) > _MAX_ATTACHMENT_CHARS:
            text = f"{text[:_MAX_ATTACHMENT_CHARS]}\n... [truncated]"

        leaf = Path(scoped_key).name
        if "-" in leaf:
            prefix, rest = leaf.split("-", 1)
            filename = rest if len(prefix) == 12 else leaf
        else:
            filename = leaf

        contexts.append(
            WorkspaceAttachmentContext(
                filename=filename,
                content=text,
                key=scoped_key,
            )
        )
    return contexts


@router.post("/stream")
async def stream_chat(
    payload: ChatStreamRequest,
    request: Request,
    auth: ClerkAuthContext = Depends(get_current_auth),  # noqa: B008
    openrouter_client: OpenRouterClient = Depends(get_openrouter_client),  # noqa: B008
    model_router: ModelRouter = Depends(get_model_router),  # noqa: B008
) -> StreamingResponse:
    """Stream OpenUI component events, text deltas, and telemetry over SSE."""
    if not openrouter_client.is_configured:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="OpenRouter API key is not configured",
        )

    attachments = await _load_attachment_contexts(
        request=request,
        auth=auth,
        attachment_keys=payload.attachment_keys,
    )
    has_attachments = payload.has_attachments or bool(attachments)

    session_store: BaseSQLSessionStore | None = None
    session_scope: SessionScope | None = None
    active_session_id: str | None = None

    if payload.session_id is not None and payload.session_id.strip():
        candidate_store = getattr(request.app.state, "session_store", None)
        if not isinstance(candidate_store, BaseSQLSessionStore):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Workspace session store is not initialized",
            )
        session_store = candidate_store
        session_scope = SessionScope(user_id=auth.user_id, org_id=auth.org_id)
        try:
            existing_session = await session_store.get_session(
                session_scope, payload.session_id
            )
        except SessionStoreError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        if existing_session is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Workspace session not found",
            )
        active_session_id = existing_session.id
        latest_message = payload.messages[-1]
        if latest_message.role == "user":
            await session_store.append_turn(
                session_scope,
                active_session_id,
                role="user",
                content=latest_message.content,
                auto_title_from_prompt=latest_message.content,
                selected_model=payload.model,
                update_selected_model="model" in payload.model_fields_set,
                require_structured_ui=payload.require_structured_ui,
            )

    prepared_messages = build_chat_messages(
        payload.messages,
        require_structured_ui=payload.require_structured_ui,
        attachments=attachments,
    )

    async def event_generator() -> AsyncIterator[str]:
        parser = OpenUIStreamParser()
        assistant_parts: list[str] = []
        emitted_components: dict[str, UIComponent] = {}
        emitted_component_ids: list[str] = []
        captured_telemetry: TelemetryPayload | None = None
        captured_error: str | None = None

        def record_event(event: StreamEvent) -> str:
            nonlocal captured_telemetry, captured_error
            if isinstance(event, TextDeltaEvent):
                assistant_parts.append(event.delta)
            elif isinstance(event, ComponentStreamEvent):
                cmp = event.component
                emitted_components[cmp.id] = cmp
                if cmp.id not in emitted_component_ids:
                    emitted_component_ids.append(cmp.id)
            elif isinstance(event, TelemetryStreamEvent):
                captured_telemetry = event.telemetry
            elif isinstance(event, ErrorStreamEvent):
                captured_error = event.message
            return format_sse_event(event)

        async def persist_assistant_turn() -> None:
            if (
                session_store is None
                or session_scope is None
                or active_session_id is None
            ):
                return
            await session_store.append_turn(
                session_scope,
                active_session_id,
                role="assistant",
                content="".join(assistant_parts),
                component_ids=emitted_component_ids,
                components=list(emitted_components.values()),
                error=captured_error,
                telemetry=captured_telemetry,
            )

        try:
            routed_stream = await model_router.stream(
                prepared_messages,
                requested_model=payload.model,
                has_attachments=has_attachments,
                require_structured_ui=payload.require_structured_ui,
                temperature=payload.temperature,
                max_tokens=payload.max_tokens,
            )
            async for chunk in routed_stream:
                if chunk.delta:
                    for parsed_event in parser.feed(chunk.delta):
                        yield record_event(parsed_event)

            for parsed_event in parser.flush():
                yield record_event(parsed_event)

            telemetry_summary = routed_stream.build_telemetry()
            yield record_event(
                TelemetryStreamEvent(
                    telemetry=TelemetryPayload(
                        model=telemetry_summary.model,
                        router_model=telemetry_summary.router_model,
                        latency_ms=telemetry_summary.latency_ms,
                        prompt_tokens=telemetry_summary.prompt_tokens,
                        completion_tokens=telemetry_summary.completion_tokens,
                        total_tokens=telemetry_summary.total_tokens,
                        estimated_cost_usd=telemetry_summary.estimated_cost_usd,
                    )
                )
            )
            await persist_assistant_turn()
            yield format_sse_event(
                DoneStreamEvent(finish_reason=routed_stream.finish_reason or "stop")
            )
        except OpenRouterError as exc:
            for parsed_event in parser.flush():
                yield record_event(parsed_event)
            yield record_event(ErrorStreamEvent(message=exc.detail, code=exc.code))
            with suppress(SessionStoreError):
                await persist_assistant_turn()
            yield format_sse_event(DoneStreamEvent(finish_reason="error"))
        except Exception:
            for parsed_event in parser.flush():
                yield record_event(parsed_event)
            yield record_event(
                ErrorStreamEvent(
                    message="Unexpected error while streaming chat response",
                    code="INTERNAL_STREAM_ERROR",
                )
            )
            with suppress(SessionStoreError):
                await persist_assistant_turn()
            yield format_sse_event(DoneStreamEvent(finish_reason="error"))

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
