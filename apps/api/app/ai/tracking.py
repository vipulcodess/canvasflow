"""Token usage, model pricing, and cost/latency telemetry tracking for OpenRouter."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field

CostSource = Literal["provider", "catalog", "unknown"]
CallStep = Literal["router", "generation"]


@dataclass(frozen=True)
class ModelPricing:
    """USD price per 1,000,000 prompt and completion tokens."""

    prompt_per_million_usd: float
    completion_per_million_usd: float


DEFAULT_MODEL_PRICING: dict[str, ModelPricing] = {
    "google/gemini-2.0-flash-001": ModelPricing(0.10, 0.40),
    "google/gemini-2.5-flash": ModelPricing(0.15, 0.60),
    "google/gemini-2.5-pro-preview": ModelPricing(1.25, 10.00),
    "openai/gpt-4o-mini": ModelPricing(0.15, 0.60),
    "openai/gpt-4o": ModelPricing(2.50, 10.00),
    "anthropic/claude-3.5-haiku": ModelPricing(0.80, 4.00),
    "anthropic/claude-3.5-sonnet": ModelPricing(3.00, 15.00),
    "anthropic/claude-3.7-sonnet": ModelPricing(3.00, 15.00),
    "deepseek/deepseek-chat": ModelPricing(0.27, 1.10),
    "deepseek/deepseek-r1": ModelPricing(0.55, 2.19),
    "meta-llama/llama-3.3-70b-instruct": ModelPricing(0.12, 0.30),
}


def _non_negative_int(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    if not math.isfinite(value) or value < 0:
        return 0
    return int(value)


def _optional_non_negative_float(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    numeric = float(value)
    if not math.isfinite(numeric) or numeric < 0:
        return None
    return numeric


class PricingCatalog:
    """Resolves per-token pricing and computes USD cost estimates for OpenRouter models."""

    def __init__(self, overrides: Mapping[str, ModelPricing] | None = None) -> None:
        self._rates: dict[str, ModelPricing] = dict(DEFAULT_MODEL_PRICING)
        if overrides:
            for model_id, pricing in overrides.items():
                self._rates[model_id.strip()] = pricing

    def get_pricing(self, model: str) -> ModelPricing | None:
        """Look up pricing for an OpenRouter model identifier."""
        normalized = model.strip()
        if not normalized:
            return None
        if normalized.endswith(":free"):
            return ModelPricing(0.0, 0.0)
        if normalized in self._rates:
            return self._rates[normalized]
        base_model, _, _variant = normalized.partition(":")
        return self._rates.get(base_model)

    def estimate_cost(
        self,
        model: str,
        prompt_tokens: int,
        completion_tokens: int,
        *,
        reported_cost: float | None = None,
    ) -> tuple[float, CostSource]:
        """Compute USD cost, preferring provider-reported cost over local catalog rates."""
        valid_reported = _optional_non_negative_float(reported_cost)
        if valid_reported is not None:
            return round(valid_reported, 8), "provider"

        pricing = self.get_pricing(model)
        if pricing is None:
            return 0.0, "unknown"

        safe_prompt = max(0, prompt_tokens)
        safe_completion = max(0, completion_tokens)
        cost = (
            safe_prompt * pricing.prompt_per_million_usd
            + safe_completion * pricing.completion_per_million_usd
        ) / 1_000_000.0
        return round(cost, 8), "catalog"


class TokenUsage(BaseModel):
    """Normalized token counts and estimated USD cost for a single model call."""

    prompt_tokens: int = Field(default=0, ge=0)
    completion_tokens: int = Field(default=0, ge=0)
    total_tokens: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(default=0.0, ge=0.0)
    cost_source: CostSource = "unknown"


def parse_usage(
    raw_usage: Mapping[str, Any] | None,
    *,
    model: str,
    pricing: PricingCatalog | None = None,
) -> TokenUsage:
    """Parse an OpenRouter `usage` object into a validated TokenUsage instance."""
    if not raw_usage:
        return TokenUsage()

    prompt_tokens = _non_negative_int(raw_usage.get("prompt_tokens"))
    completion_tokens = _non_negative_int(raw_usage.get("completion_tokens"))
    raw_total = _non_negative_int(raw_usage.get("total_tokens"))
    total_tokens = raw_total if raw_total > 0 else prompt_tokens + completion_tokens

    reported_cost = _optional_non_negative_float(
        raw_usage.get("cost") if "cost" in raw_usage else raw_usage.get("total_cost")
    )
    catalog = pricing or PricingCatalog()
    estimated_cost_usd, cost_source = catalog.estimate_cost(
        model,
        prompt_tokens,
        completion_tokens,
        reported_cost=reported_cost,
    )

    return TokenUsage(
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        total_tokens=total_tokens,
        estimated_cost_usd=estimated_cost_usd,
        cost_source=cost_source,
    )


class TelemetrySummary(BaseModel):
    """Aggregated telemetry payload aligned with `@canvasflow/schemas` TelemetryPayload."""

    model: str = Field(min_length=1)
    router_model: str | None = None
    latency_ms: float = Field(ge=0.0)
    prompt_tokens: int = Field(ge=0)
    completion_tokens: int = Field(ge=0)
    total_tokens: int = Field(ge=0)
    estimated_cost_usd: float = Field(ge=0.0)


class UsageRecord(BaseModel):
    """Recorded metrics for an individual OpenRouter API call."""

    step: CallStep
    model: str = Field(min_length=1)
    latency_ms: float = Field(ge=0.0)
    usage: TokenUsage


class ModelUsageAggregate(BaseModel):
    """Cumulative token and cost summary for a specific model."""

    model: str
    calls: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    estimated_cost_usd: float = 0.0
    total_latency_ms: float = 0.0


class UsageTracker:
    """Tracks per-step and cumulative token counts, latency, and USD costs."""

    def __init__(self) -> None:
        self._records: list[UsageRecord] = []

    @property
    def records(self) -> tuple[UsageRecord, ...]:
        """Return an immutable snapshot of all recorded calls."""
        return tuple(self._records)

    def record(
        self,
        *,
        step: CallStep,
        model: str,
        latency_ms: float,
        usage: TokenUsage,
    ) -> UsageRecord:
        """Record a single OpenRouter call's usage and latency."""
        entry = UsageRecord(
            step=step,
            model=model,
            latency_ms=round(max(0.0, latency_ms), 3),
            usage=usage,
        )
        self._records.append(entry)
        return entry

    @property
    def total_prompt_tokens(self) -> int:
        return sum(r.usage.prompt_tokens for r in self._records)

    @property
    def total_completion_tokens(self) -> int:
        return sum(r.usage.completion_tokens for r in self._records)

    @property
    def total_tokens(self) -> int:
        return sum(r.usage.total_tokens for r in self._records)

    @property
    def total_cost_usd(self) -> float:
        return round(sum(r.usage.estimated_cost_usd for r in self._records), 8)

    @property
    def total_latency_ms(self) -> float:
        return round(sum(r.latency_ms for r in self._records), 3)

    def by_model(self) -> dict[str, ModelUsageAggregate]:
        """Return cumulative usage grouped by model identifier."""
        grouped: dict[str, ModelUsageAggregate] = {}
        for entry in self._records:
            agg = grouped.get(entry.model)
            if agg is None:
                agg = ModelUsageAggregate(model=entry.model)
                grouped[entry.model] = agg
            agg.calls += 1
            agg.prompt_tokens += entry.usage.prompt_tokens
            agg.completion_tokens += entry.usage.completion_tokens
            agg.total_tokens += entry.usage.total_tokens
            agg.estimated_cost_usd = round(
                agg.estimated_cost_usd + entry.usage.estimated_cost_usd,
                8,
            )
            agg.total_latency_ms = round(agg.total_latency_ms + entry.latency_ms, 3)
        return grouped

    def build_telemetry(
        self,
        *,
        model: str,
        router_model: str | None = None,
    ) -> TelemetrySummary:
        """Build a combined TelemetrySummary across all recorded steps in a turn."""
        return TelemetrySummary(
            model=model,
            router_model=router_model,
            latency_ms=self.total_latency_ms,
            prompt_tokens=self.total_prompt_tokens,
            completion_tokens=self.total_completion_tokens,
            total_tokens=self.total_tokens,
            estimated_cost_usd=self.total_cost_usd,
        )
