"""Unit tests for token usage, pricing catalog, and cost/latency tracking."""

from __future__ import annotations

import pytest

from app.ai.tracking import (
    ModelPricing,
    PricingCatalog,
    TokenUsage,
    UsageTracker,
    parse_usage,
)


def test_pricing_catalog_lookup_and_variants() -> None:
    catalog = PricingCatalog(
        overrides={"custom/my-model": ModelPricing(2.0, 6.0)},
    )

    assert catalog.get_pricing("openai/gpt-4o-mini") == ModelPricing(0.15, 0.60)
    assert catalog.get_pricing("openai/gpt-4o-mini:nitro") == ModelPricing(0.15, 0.60)
    assert catalog.get_pricing("meta-llama/llama-3.3-70b-instruct:free") == ModelPricing(0.0, 0.0)
    assert catalog.get_pricing("custom/my-model") == ModelPricing(2.0, 6.0)
    assert catalog.get_pricing("unknown/model-x") is None


def test_estimate_cost_prefers_provider_reported_cost() -> None:
    catalog = PricingCatalog()

    cost, source = catalog.estimate_cost(
        "openai/gpt-4o-mini",
        prompt_tokens=1_000,
        completion_tokens=500,
        reported_cost=0.0042,
    )
    assert source == "provider"
    assert cost == pytest.approx(0.0042)

    catalog_cost, catalog_source = catalog.estimate_cost(
        "openai/gpt-4o-mini",
        prompt_tokens=1_000_000,
        completion_tokens=500_000,
    )
    assert catalog_source == "catalog"
    # 1M * 0.15 + 0.5M * 0.60 = 0.45
    assert catalog_cost == pytest.approx(0.45)

    unknown_cost, unknown_source = catalog.estimate_cost(
        "unknown/model",
        prompt_tokens=100,
        completion_tokens=50,
    )
    assert unknown_source == "unknown"
    assert unknown_cost == 0.0


def test_parse_usage_normalizes_missing_total_and_invalid_values() -> None:
    usage = parse_usage(
        {"prompt_tokens": 120, "completion_tokens": 80},
        model="google/gemini-2.0-flash-001",
    )
    assert usage.prompt_tokens == 120
    assert usage.completion_tokens == 80
    assert usage.total_tokens == 200
    assert usage.cost_source == "catalog"
    # (120 * 0.10 + 80 * 0.40) / 1_000_000 = 0.000044
    assert usage.estimated_cost_usd == pytest.approx(0.000044)

    sanitized = parse_usage(
        {
            "prompt_tokens": True,
            "completion_tokens": -5,
            "total_tokens": "bad",
            "total_cost": 0.0015,
        },
        model="openai/gpt-4o",
    )
    assert sanitized.prompt_tokens == 0
    assert sanitized.completion_tokens == 0
    assert sanitized.total_tokens == 0
    assert sanitized.cost_source == "provider"
    assert sanitized.estimated_cost_usd == pytest.approx(0.0015)

    assert parse_usage(None, model="openai/gpt-4o") == TokenUsage()


def test_usage_tracker_aggregates_steps_and_by_model() -> None:
    tracker = UsageTracker()
    tracker.record(
        step="router",
        model="google/gemini-2.0-flash-001",
        latency_ms=42.5,
        usage=TokenUsage(
            prompt_tokens=50,
            completion_tokens=15,
            total_tokens=65,
            estimated_cost_usd=0.000011,
            cost_source="catalog",
        ),
    )
    tracker.record(
        step="generation",
        model="anthropic/claude-3.7-sonnet",
        latency_ms=510.25,
        usage=TokenUsage(
            prompt_tokens=200,
            completion_tokens=300,
            total_tokens=500,
            estimated_cost_usd=0.0051,
            cost_source="provider",
        ),
    )

    assert len(tracker.records) == 2
    assert tracker.total_prompt_tokens == 250
    assert tracker.total_completion_tokens == 315
    assert tracker.total_tokens == 565
    assert tracker.total_latency_ms == pytest.approx(552.75)
    assert tracker.total_cost_usd == pytest.approx(0.005111)

    by_model = tracker.by_model()
    assert set(by_model.keys()) == {
        "google/gemini-2.0-flash-001",
        "anthropic/claude-3.7-sonnet",
    }
    assert by_model["anthropic/claude-3.7-sonnet"].calls == 1
    assert by_model["anthropic/claude-3.7-sonnet"].total_tokens == 500

    telemetry = tracker.build_telemetry(
        model="anthropic/claude-3.7-sonnet",
        router_model="google/gemini-2.0-flash-001",
    )
    assert telemetry.model == "anthropic/claude-3.7-sonnet"
    assert telemetry.router_model == "google/gemini-2.0-flash-001"
    assert telemetry.total_tokens == 565
    assert telemetry.estimated_cost_usd == pytest.approx(0.005111)
