"""Unit tests for multi-model routing between fast and reasoning/UI models."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.ai.openrouter import ChatMessage, OpenRouterClient
from app.ai.router import ModelRouter, RoutingConfig, classify_prompt_heuristic
from app.ai.tracking import UsageTracker
from app.config import Settings


def test_heuristic_classifier_fast_vs_reasoning() -> None:
    fast_tier, _ = classify_prompt_heuristic([ChatMessage(role="user", content="Hi there!")])
    assert fast_tier == "fast"

    ui_tier, _ = classify_prompt_heuristic(
        [ChatMessage(role="user", content="Build a bar chart comparing Q1 and Q2 revenue")]
    )
    assert ui_tier == "reasoning"

    flag_tier, _ = classify_prompt_heuristic(
        [ChatMessage(role="user", content="Summarize this")],
        has_attachments=True,
    )
    assert flag_tier == "reasoning"

    structured_tier, _ = classify_prompt_heuristic(
        [ChatMessage(role="user", content="Hello")],
        require_structured_ui=True,
    )
    assert structured_tier == "reasoning"


async def test_explicit_model_override_skips_router_call() -> None:
    calls = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json={})

    http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    client = OpenRouterClient(api_key="sk-or-test", http_client=http)
    router = ModelRouter(client=client)

    decision = await router.route(
        [ChatMessage(role="user", content="Compare databases")],
        requested_model="deepseek/deepseek-r1",
    )
    await http.aclose()

    assert calls == 0
    assert decision.tier == "override"
    assert decision.strategy == "override"
    assert decision.selected_model == "deepseek/deepseek-r1"
    assert decision.router_model is None


async def test_llm_router_selects_fast_and_reasoning_and_tracks_combined_cost() -> None:
    requests_seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        requests_seen.append(body)
        if body["model"] == "google/gemini-2.0-flash-001":
            return httpx.Response(
                200,
                json={
                    "model": "google/gemini-2.0-flash-001",
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {
                                "role": "assistant",
                                "content": (
                                    '```json\n{"tier": "reasoning", '
                                    '"reason": "Needs architecture diagram"}\n```'
                                ),
                            },
                        }
                    ],
                    "usage": {
                        "prompt_tokens": 80,
                        "completion_tokens": 18,
                        "total_tokens": 98,
                        "cost": 0.000015,
                    },
                },
            )
        return httpx.Response(
            200,
            json={
                "model": "anthropic/claude-3.7-sonnet",
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": "Here is the requested Mermaid architecture diagram.",
                        },
                    }
                ],
                "usage": {
                    "prompt_tokens": 300,
                    "completion_tokens": 150,
                    "total_tokens": 450,
                    "cost": 0.00315,
                },
            },
        )

    http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    client = OpenRouterClient(api_key="sk-or-test", http_client=http)
    router = ModelRouter(
        client=client,
        config=RoutingConfig(
            router_model="google/gemini-2.0-flash-001",
            fast_model="openai/gpt-4o-mini",
            reasoning_model="anthropic/claude-3.7-sonnet",
            enable_llm_routing=True,
        ),
    )
    session_tracker = UsageTracker()

    result = await router.complete(
        [ChatMessage(role="user", content="Draw our system architecture diagram")],
        tracker=session_tracker,
    )
    await http.aclose()

    assert len(requests_seen) == 2
    assert requests_seen[0]["model"] == "google/gemini-2.0-flash-001"
    assert requests_seen[1]["model"] == "anthropic/claude-3.7-sonnet"

    assert result.decision.tier == "reasoning"
    assert result.decision.strategy == "llm_router"
    assert result.decision.router_model == "google/gemini-2.0-flash-001"
    assert result.decision.reason == "Needs architecture diagram"

    assert result.telemetry.model == "anthropic/claude-3.7-sonnet"
    assert result.telemetry.router_model == "google/gemini-2.0-flash-001"
    assert result.telemetry.prompt_tokens == 380
    assert result.telemetry.completion_tokens == 168
    assert result.telemetry.total_tokens == 548
    assert result.telemetry.estimated_cost_usd == pytest.approx(0.003165)

    assert len(session_tracker.records) == 2
    assert session_tracker.total_tokens == 548


async def test_llm_router_routes_simple_query_to_fast_model() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        if body["model"] == "google/gemini-2.0-flash-001":
            return httpx.Response(
                200,
                json={
                    "model": "google/gemini-2.0-flash-001",
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {
                                "role": "assistant",
                                "content": '{"tier": "fast", "reason": "Simple factual question"}',
                            },
                        }
                    ],
                    "usage": {"prompt_tokens": 60, "completion_tokens": 12},
                },
            )
        return httpx.Response(
            200,
            json={
                "model": "openai/gpt-4o-mini",
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": "HTTP 429 means Too Many Requests.",
                        },
                    }
                ],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10},
            },
        )

    http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    client = OpenRouterClient(api_key="sk-or-test", http_client=http)
    router = ModelRouter(client=client)

    result = await router.complete(
        [ChatMessage(role="user", content="What is HTTP 429?")],
    )
    await http.aclose()

    assert result.decision.tier == "fast"
    assert result.decision.selected_model == "openai/gpt-4o-mini"
    assert result.telemetry.model == "openai/gpt-4o-mini"
    assert result.telemetry.router_model == "google/gemini-2.0-flash-001"
    assert result.telemetry.total_tokens == 102


async def test_router_falls_back_to_heuristic_when_router_call_fails_or_invalid() -> None:
    def failing_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": {"message": "Router unavailable"}})

    http_fail = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(failing_handler),
    )
    client_fail = OpenRouterClient(
        api_key="sk-or-test",
        max_retries=0,
        http_client=http_fail,
    )
    router_fail = ModelRouter(client=client_fail)

    decision_fail = await router_fail.route(
        [ChatMessage(role="user", content="Generate a comparison table of vector DBs")],
    )
    await http_fail.aclose()

    assert decision_fail.tier == "reasoning"
    assert decision_fail.strategy == "heuristic"
    assert decision_fail.selected_model == "anthropic/claude-3.7-sonnet"
    assert "fallback" in decision_fail.reason

    def invalid_json_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "model": "google/gemini-2.0-flash-001",
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"role": "assistant", "content": "not json at all"},
                    }
                ],
                "usage": {"prompt_tokens": 40, "completion_tokens": 5},
            },
        )

    http_invalid = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(invalid_json_handler),
    )
    client_invalid = OpenRouterClient(api_key="sk-or-test", http_client=http_invalid)
    router_invalid = ModelRouter(client=client_invalid)

    decision_invalid = await router_invalid.route(
        [ChatMessage(role="user", content="Hey")],
    )
    await http_invalid.aclose()

    assert decision_invalid.tier == "fast"
    assert decision_invalid.strategy == "heuristic"
    assert decision_invalid.router_usage.total_tokens == 45


def test_model_router_from_settings() -> None:
    settings = Settings(
        openrouter_api_key="sk-test",
        openrouter_router_model="google/gemini-2.5-flash",
        openrouter_fast_model="openai/gpt-4o-mini",
        openrouter_reasoning_model="openai/gpt-4o",
        openrouter_enable_llm_routing=False,
    )
    client = OpenRouterClient(api_key=settings.openrouter_api_key)
    router = ModelRouter.from_settings(client, settings)

    assert router.config.router_model == "google/gemini-2.5-flash"
    assert router.config.fast_model == "openai/gpt-4o-mini"
    assert router.config.reasoning_model == "openai/gpt-4o"
    assert router.config.enable_llm_routing is False


async def test_model_router_stream_tracks_usage_and_telemetry() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        if body["model"] == "google/gemini-2.0-flash-001":
            return httpx.Response(
                200,
                json={
                    "model": "google/gemini-2.0-flash-001",
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {
                                "role": "assistant",
                                "content": '{"tier": "fast", "reason": "Quick greeting"}',
                            },
                        }
                    ],
                    "usage": {"prompt_tokens": 30, "completion_tokens": 10, "cost": 0.00001},
                },
            )
        c1 = json.dumps(
            {"model": "openai/gpt-4o-mini", "choices": [{"delta": {"content": "Hi!"}}]}
        )
        c2 = json.dumps(
            {
                "model": "openai/gpt-4o-mini",
                "choices": [{"delta": {}, "finish_reason": "stop"}],
            }
        )
        c3 = json.dumps(
            {
                "model": "openai/gpt-4o-mini",
                "choices": [],
                "usage": {"prompt_tokens": 15, "completion_tokens": 5, "cost": 0.00002},
            }
        )
        sse_payload = f"data: {c1}\n\ndata: {c2}\n\ndata: {c3}\n\ndata: [DONE]\n\n".encode()
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_payload,
        )

    http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    client = OpenRouterClient(api_key="sk-or-test", http_client=http)
    router = ModelRouter(client=client)
    session_tracker = UsageTracker()

    routed_stream = await router.stream(
        [ChatMessage(role="user", content="Hi!")],
        tracker=session_tracker,
    )
    deltas = [chunk.delta async for chunk in routed_stream]
    await http.aclose()

    telemetry = routed_stream.build_telemetry()
    assert "".join(deltas) == "Hi!"
    assert routed_stream.decision.tier == "fast"
    assert routed_stream.finish_reason == "stop"
    assert telemetry.model == "openai/gpt-4o-mini"
    assert telemetry.router_model == "google/gemini-2.0-flash-001"
    assert telemetry.prompt_tokens == 45
    assert telemetry.completion_tokens == 15
    assert telemetry.total_tokens == 60
    assert telemetry.estimated_cost_usd == pytest.approx(0.00003)
    assert len(session_tracker.records) == 2
