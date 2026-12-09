"""Multi-model routing between a fast router model and a reasoning/Generative UI model."""

from __future__ import annotations

import json
import re
import time
from collections.abc import AsyncIterator, Mapping, Sequence
from typing import TYPE_CHECKING, Any, Literal

from pydantic import BaseModel, Field

from app.ai.openrouter import (
    ChatCompletionResult,
    ChatMessage,
    OpenRouterClient,
    OpenRouterError,
    StreamChunk,
)
from app.ai.tracking import TelemetrySummary, TokenUsage, UsageTracker

if TYPE_CHECKING:
    from app.config import Settings

RouteTier = Literal["fast", "reasoning", "override"]
RoutingStrategy = Literal["override", "heuristic", "llm_router"]

_REASONING_KEYWORDS_RE = re.compile(
    r"\b("
    r"chart|graph|plot|table|diagram|mermaid|flowchart|architecture|dashboard|"
    r"schema|sql|json|ui|component|card|code|refactor|debug|architect|"
    r"analyze|analyse|compare|comparison|benchmark|trade-?offs?|design|"
    r"step-by-step|derive|proof|optimize|migration|visualize|visualise"
    r")\b",
    re.IGNORECASE,
)

_ROUTER_SYSTEM_PROMPT = (
    "You are a fast routing classifier for CanvasFlow, a Generative UI AI workspace.\n"
    "Classify the user's latest request into exactly one tier:\n"
    '- "fast": simple greetings, short factual lookups, quick definitions, or brief text edits.\n'
    '- "reasoning": requests needing charts, tables, diagrams, code blocks, structured UI, '
    "multi-step analysis, comparisons, debugging, or complex reasoning.\n"
    'Respond ONLY with compact JSON: {"tier": "fast" | "reasoning", "reason": "<short reason>"}.'
)


class RoutingConfig(BaseModel):
    """Model selection configuration for multi-model routing."""

    router_model: str = Field(default="google/gemini-2.0-flash-001", min_length=1)
    fast_model: str = Field(default="openai/gpt-4o-mini", min_length=1)
    reasoning_model: str = Field(default="anthropic/claude-3.7-sonnet", min_length=1)
    enable_llm_routing: bool = True
    llm_routing_max_tokens: int = Field(default=80, ge=16, le=512)


class RouteDecision(BaseModel):
    """Result of routing a request to either the fast or reasoning/UI model."""

    tier: RouteTier
    selected_model: str = Field(min_length=1)
    router_model: str | None = None
    reason: str
    strategy: RoutingStrategy
    router_usage: TokenUsage = Field(default_factory=TokenUsage)
    router_latency_ms: float = Field(default=0.0, ge=0.0)


class RoutedCompletionResult(BaseModel):
    """Combined completion output, routing decision, and turn-level telemetry."""

    content: str
    decision: RouteDecision
    completion: ChatCompletionResult
    telemetry: TelemetrySummary


class RoutedStream:
    """Async iterable stream bound to a ModelRouter decision and turn UsageTracker."""

    def __init__(
        self,
        *,
        decision: RouteDecision,
        turn_tracker: UsageTracker,
        session_tracker: UsageTracker | None,
        chunks: AsyncIterator[StreamChunk],
    ) -> None:
        self.decision = decision
        self.active_model: str = decision.selected_model
        self.finish_reason: str | None = None
        self._turn_tracker = turn_tracker
        self._session_tracker = session_tracker
        self._chunks = chunks
        self._finalized = False

    async def __aiter__(self) -> AsyncIterator[StreamChunk]:
        started = time.perf_counter()
        final_usage: TokenUsage | None = None
        try:
            async for chunk in self._chunks:
                if chunk.model:
                    self.active_model = chunk.model
                if chunk.finish_reason:
                    self.finish_reason = chunk.finish_reason
                if chunk.usage is not None:
                    final_usage = chunk.usage
                yield chunk
        finally:
            if not self._finalized:
                self._finalized = True
                latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
                self._turn_tracker.record(
                    step="generation",
                    model=self.active_model,
                    latency_ms=latency_ms,
                    usage=final_usage or TokenUsage(),
                )
                if self._session_tracker is not None:
                    for entry in self._turn_tracker.records:
                        self._session_tracker.record(
                            step=entry.step,
                            model=entry.model,
                            latency_ms=entry.latency_ms,
                            usage=entry.usage,
                        )

    def build_telemetry(self) -> TelemetrySummary:
        """Build combined TelemetrySummary for the routed streaming turn."""
        return self._turn_tracker.build_telemetry(
            model=self.active_model,
            router_model=self.decision.router_model,
        )


def _latest_user_prompt(messages: Sequence[ChatMessage]) -> str:
    for msg in reversed(messages):
        if msg.role == "user" and msg.content.strip():
            return msg.content.strip()
    return messages[-1].content.strip() if messages else ""


def classify_prompt_heuristic(
    messages: Sequence[ChatMessage],
    *,
    has_attachments: bool = False,
    require_structured_ui: bool = False,
) -> tuple[Literal["fast", "reasoning"], str]:
    """Deterministically classify a prompt into `fast` or `reasoning` tier."""
    if require_structured_ui:
        return "reasoning", "Structured Generative UI output requested"
    if has_attachments:
        return "reasoning", "Workspace file attachments require deeper context synthesis"

    prompt = _latest_user_prompt(messages)
    if not prompt:
        return "fast", "Empty or trivial prompt routed to fast model"

    if _REASONING_KEYWORDS_RE.search(prompt):
        return "reasoning", "Prompt indicates UI generation, code, or analytical reasoning"

    if len(prompt) >= 350 or prompt.count("\n") >= 4:
        return "reasoning", "Long or multi-part prompt routed to reasoning model"

    if len(messages) > 6:
        return "reasoning", "Extended multi-turn conversation routed to reasoning model"

    return "fast", "Short conversational or lookup prompt routed to fast model"


def _parse_router_json(raw_text: str) -> tuple[Literal["fast", "reasoning"], str] | None:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.DOTALL).strip()

    try:
        parsed = json.loads(cleaned)
    except ValueError:
        match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if not match:
            return None
        try:
            parsed = json.loads(match.group(0))
        except ValueError:
            return None

    if not isinstance(parsed, Mapping):
        return None

    tier_raw = parsed.get("tier")
    if not isinstance(tier_raw, str):
        return None
    tier_norm = tier_raw.strip().lower()
    if tier_norm not in ("fast", "reasoning"):
        return None

    reason_raw = parsed.get("reason")
    reason = (
        reason_raw.strip()
        if isinstance(reason_raw, str) and reason_raw.strip()
        else f"Classified as {tier_norm} by router model"
    )
    return ("reasoning" if tier_norm == "reasoning" else "fast"), reason


class ModelRouter:
    """Routes requests across a fast router model and a reasoning/UI model with cost tracking."""

    def __init__(
        self,
        *,
        client: OpenRouterClient,
        config: RoutingConfig | None = None,
    ) -> None:
        self._client = client
        self._config = config or RoutingConfig()

    @classmethod
    def from_settings(cls, client: OpenRouterClient, settings: Settings) -> ModelRouter:
        """Build a ModelRouter configured from application Settings."""
        return cls(
            client=client,
            config=RoutingConfig(
                router_model=settings.openrouter_router_model,
                fast_model=settings.openrouter_fast_model,
                reasoning_model=settings.openrouter_reasoning_model,
                enable_llm_routing=settings.openrouter_enable_llm_routing,
            ),
        )

    @property
    def config(self) -> RoutingConfig:
        """Return the active routing configuration."""
        return self._config

    def _model_for_tier(self, tier: Literal["fast", "reasoning"]) -> str:
        return (
            self._config.reasoning_model if tier == "reasoning" else self._config.fast_model
        )

    async def route(
        self,
        messages: Sequence[ChatMessage],
        *,
        requested_model: str | None = None,
        has_attachments: bool = False,
        require_structured_ui: bool = False,
        tracker: UsageTracker | None = None,
    ) -> RouteDecision:
        """Select the target model for the given conversation and record router usage."""
        normalized_override = requested_model.strip() if requested_model else ""
        if normalized_override and normalized_override.lower() != "auto":
            return RouteDecision(
                tier="override",
                selected_model=normalized_override,
                router_model=None,
                reason=f"Explicit model override requested ({normalized_override})",
                strategy="override",
            )

        if require_structured_ui or has_attachments or not self._config.enable_llm_routing:
            tier, reason = classify_prompt_heuristic(
                messages,
                has_attachments=has_attachments,
                require_structured_ui=require_structured_ui,
            )
            return RouteDecision(
                tier=tier,
                selected_model=self._model_for_tier(tier),
                router_model=None,
                reason=reason,
                strategy="heuristic",
            )

        prompt = _latest_user_prompt(messages)
        router_messages = [
            ChatMessage(role="system", content=_ROUTER_SYSTEM_PROMPT),
            ChatMessage(role="user", content=prompt or "Hello"),
        ]

        try:
            router_result = await self._client.complete(
                model=self._config.router_model,
                messages=router_messages,
                temperature=0.0,
                max_tokens=self._config.llm_routing_max_tokens,
                response_format={"type": "json_object"},
            )
        except OpenRouterError:
            tier, reason = classify_prompt_heuristic(
                messages,
                has_attachments=has_attachments,
                require_structured_ui=require_structured_ui,
            )
            return RouteDecision(
                tier=tier,
                selected_model=self._model_for_tier(tier),
                router_model=None,
                reason=f"{reason} (fallback after router error)",
                strategy="heuristic",
            )

        if tracker is not None:
            tracker.record(
                step="router",
                model=router_result.model,
                latency_ms=router_result.latency_ms,
                usage=router_result.usage,
            )

        parsed = _parse_router_json(router_result.content)
        if parsed is None:
            tier, reason = classify_prompt_heuristic(
                messages,
                has_attachments=has_attachments,
                require_structured_ui=require_structured_ui,
            )
            return RouteDecision(
                tier=tier,
                selected_model=self._model_for_tier(tier),
                router_model=router_result.model,
                reason=f"{reason} (fallback after unparseable router output)",
                strategy="heuristic",
                router_usage=router_result.usage,
                router_latency_ms=router_result.latency_ms,
            )

        tier, reason = parsed
        return RouteDecision(
            tier=tier,
            selected_model=self._model_for_tier(tier),
            router_model=router_result.model,
            reason=reason,
            strategy="llm_router",
            router_usage=router_result.usage,
            router_latency_ms=router_result.latency_ms,
        )

    async def complete(
        self,
        messages: Sequence[ChatMessage],
        *,
        requested_model: str | None = None,
        has_attachments: bool = False,
        require_structured_ui: bool = False,
        temperature: float | None = None,
        max_tokens: int | None = None,
        response_format: Mapping[str, Any] | None = None,
        tracker: UsageTracker | None = None,
    ) -> RoutedCompletionResult:
        """Route the request, execute the selected model, and return combined telemetry."""
        turn_tracker = UsageTracker()
        decision = await self.route(
            messages,
            requested_model=requested_model,
            has_attachments=has_attachments,
            require_structured_ui=require_structured_ui,
            tracker=turn_tracker,
        )

        completion = await self._client.complete(
            model=decision.selected_model,
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
            response_format=response_format,
        )
        turn_tracker.record(
            step="generation",
            model=completion.model,
            latency_ms=completion.latency_ms,
            usage=completion.usage,
        )

        if tracker is not None:
            for entry in turn_tracker.records:
                tracker.record(
                    step=entry.step,
                    model=entry.model,
                    latency_ms=entry.latency_ms,
                    usage=entry.usage,
                )

        telemetry = turn_tracker.build_telemetry(
            model=completion.model,
            router_model=decision.router_model,
        )
        return RoutedCompletionResult(
            content=completion.content,
            decision=decision,
            completion=completion,
            telemetry=telemetry,
        )

    async def stream(
        self,
        messages: Sequence[ChatMessage],
        *,
        requested_model: str | None = None,
        has_attachments: bool = False,
        require_structured_ui: bool = False,
        temperature: float | None = None,
        max_tokens: int | None = None,
        response_format: Mapping[str, Any] | None = None,
        tracker: UsageTracker | None = None,
    ) -> RoutedStream:
        """Route the request and return a tracked async stream over OpenRouter chunks."""
        turn_tracker = UsageTracker()
        decision = await self.route(
            messages,
            requested_model=requested_model,
            has_attachments=has_attachments,
            require_structured_ui=require_structured_ui,
            tracker=turn_tracker,
        )
        chunks = self._client.stream_complete(
            model=decision.selected_model,
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
            response_format=response_format,
        )
        return RoutedStream(
            decision=decision,
            turn_tracker=turn_tracker,
            session_tracker=tracker,
            chunks=chunks,
        )
