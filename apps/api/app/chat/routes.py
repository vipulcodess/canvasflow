"""FastAPI SSE streaming chat endpoint emitting OpenUI component and text delta events."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

from canvasflow_schemas import (
    DoneStreamEvent,
    ErrorStreamEvent,
    StreamEvent,
    TelemetryPayload,
    TelemetryStreamEvent,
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

    prepared_messages = build_chat_messages(
        payload.messages,
        require_structured_ui=payload.require_structured_ui,
        attachments=attachments,
    )

    async def event_generator() -> AsyncIterator[str]:
        parser = OpenUIStreamParser()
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
                        yield format_sse_event(parsed_event)

            for parsed_event in parser.flush():
                yield format_sse_event(parsed_event)

            telemetry_summary = routed_stream.build_telemetry()
            yield format_sse_event(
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
            yield format_sse_event(
                DoneStreamEvent(finish_reason=routed_stream.finish_reason or "stop")
            )
        except OpenRouterError as exc:
            for parsed_event in parser.flush():
                yield format_sse_event(parsed_event)
            yield format_sse_event(ErrorStreamEvent(message=exc.detail, code=exc.code))
            yield format_sse_event(DoneStreamEvent(finish_reason="error"))
        except Exception:
            for parsed_event in parser.flush():
                yield format_sse_event(parsed_event)
            yield format_sse_event(
                ErrorStreamEvent(
                    message="Unexpected error while streaming chat response",
                    code="INTERNAL_STREAM_ERROR",
                )
            )
            yield format_sse_event(DoneStreamEvent(finish_reason="error"))

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
