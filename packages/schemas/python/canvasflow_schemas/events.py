"""Streaming SSE event and telemetry schema definitions for CanvasFlow.

Mirrors `packages/schemas/src/events.ts`.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BeforeValidator, Field, TypeAdapter

from canvasflow_schemas.components import SchemaBaseModel, UIComponent, _reject_bool

STREAM_EVENT_TYPES: tuple[str, ...] = (
    "text_delta",
    "component",
    "telemetry",
    "error",
    "done",
)

StreamEventType = Literal["text_delta", "component", "telemetry", "error", "done"]

NonNegativeInt = Annotated[int, BeforeValidator(_reject_bool), Field(ge=0)]
NonNegativeFloat = Annotated[float, BeforeValidator(_reject_bool), Field(ge=0.0)]


class TelemetryPayload(SchemaBaseModel):
    """Per-message model routing, latency, token, and cost telemetry."""

    model: str = Field(min_length=1)
    router_model: str | None = None
    latency_ms: NonNegativeFloat
    prompt_tokens: NonNegativeInt
    completion_tokens: NonNegativeInt
    total_tokens: NonNegativeInt
    estimated_cost_usd: NonNegativeFloat


class TextDeltaEvent(SchemaBaseModel):
    """Incremental text chunk emitted over SSE."""

    type: Literal["text_delta"] = "text_delta"
    delta: str


class ComponentStreamEvent(SchemaBaseModel):
    """Structured OpenUI component emitted over SSE."""

    type: Literal["component"] = "component"
    component: UIComponent


class TelemetryStreamEvent(SchemaBaseModel):
    """Execution telemetry emitted over SSE."""

    type: Literal["telemetry"] = "telemetry"
    telemetry: TelemetryPayload


class ErrorStreamEvent(SchemaBaseModel):
    """Streamed error payload."""

    type: Literal["error"] = "error"
    message: str = Field(min_length=1)
    code: str | None = None


class DoneStreamEvent(SchemaBaseModel):
    """Terminal SSE completion marker."""

    type: Literal["done"] = "done"
    finish_reason: str | None = None


StreamEvent = Annotated[
    TextDeltaEvent
    | ComponentStreamEvent
    | TelemetryStreamEvent
    | ErrorStreamEvent
    | DoneStreamEvent,
    Field(discriminator="type"),
]

stream_event_adapter: TypeAdapter[StreamEvent] = TypeAdapter(StreamEvent)


def parse_stream_event(data: Any) -> StreamEvent:
    """Validate and parse any SSE stream event payload into its concrete model."""
    return stream_event_adapter.validate_python(data)
