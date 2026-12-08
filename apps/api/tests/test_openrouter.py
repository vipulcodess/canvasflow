"""Unit tests for the async OpenRouter HTTP client."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.ai.openrouter import (
    ChatMessage,
    OpenRouterClient,
    OpenRouterConfigError,
    OpenRouterRateLimitError,
    OpenRouterUpstreamError,
)


def _mock_client(handler: Any) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )


async def test_missing_api_key_raises_config_error() -> None:
    async with OpenRouterClient(api_key=None) as client:
        assert client.is_configured is False
        with pytest.raises(OpenRouterConfigError) as exc_info:
            await client.complete(
                model="openai/gpt-4o-mini",
                messages=[ChatMessage(role="user", content="hi")],
            )
    assert exc_info.value.status_code == 503


async def test_complete_sends_headers_and_parses_usage_and_cost() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["headers"] = dict(request.headers)
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "id": "gen-123",
                "model": "openai/gpt-4o-mini",
                "choices": [
                    {
                        "index": 0,
                        "finish_reason": "stop",
                        "message": {
                            "role": "assistant",
                            "content": [{"type": "text", "text": "Hello "}, {"text": "world!"}],
                        },
                    }
                ],
                "usage": {
                    "prompt_tokens": 25,
                    "completion_tokens": 10,
                    "total_tokens": 35,
                    "cost": 0.000012,
                },
            },
        )

    http = _mock_client(handler)
    async with OpenRouterClient(
        api_key="sk-or-test",
        app_url="https://canvasflow.dev",
        app_title="CanvasFlow Test",
        http_client=http,
    ) as client:
        result = await client.complete(
            model="openai/gpt-4o-mini",
            messages=[ChatMessage(role="user", content="Say hi")],
            temperature=0.2,
            max_tokens=150,
            response_format={"type": "json_object"},
        )
    await http.aclose()

    assert captured["url"] == "https://openrouter.ai/api/v1/chat/completions"
    assert captured["headers"]["authorization"] == "Bearer sk-or-test"
    assert captured["headers"]["http-referer"] == "https://canvasflow.dev"
    assert captured["headers"]["x-title"] == "CanvasFlow Test"
    assert captured["body"]["usage"] == {"include": True}
    assert captured["body"]["temperature"] == 0.2
    assert captured["body"]["max_tokens"] == 150
    assert captured["body"]["response_format"] == {"type": "json_object"}

    assert result.id == "gen-123"
    assert result.model == "openai/gpt-4o-mini"
    assert result.content == "Hello world!"
    assert result.finish_reason == "stop"
    assert result.usage.total_tokens == 35
    assert result.usage.estimated_cost_usd == pytest.approx(0.000012)
    assert result.usage.cost_source == "provider"
    assert result.latency_ms >= 0.0


async def test_complete_retries_transient_error_then_succeeds() -> None:
    attempts = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(
                429,
                json={"error": {"message": "Rate limit hit", "code": 429}},
            )
        return httpx.Response(
            200,
            json={
                "model": "openai/gpt-4o-mini",
                "choices": [
                    {"finish_reason": "stop", "message": {"role": "assistant", "content": "OK"}}
                ],
                "usage": {"prompt_tokens": 10, "completion_tokens": 2},
            },
        )

    http = _mock_client(handler)
    async with OpenRouterClient(
        api_key="sk-or-test",
        max_retries=1,
        retry_backoff_seconds=0.0,
        http_client=http,
    ) as client:
        result = await client.complete(
            model="openai/gpt-4o-mini",
            messages=[ChatMessage(role="user", content="ping")],
        )
    await http.aclose()

    assert attempts == 2
    assert result.content == "OK"
    assert result.usage.cost_source == "catalog"


async def test_complete_does_not_retry_400_and_raises_rate_limit_when_exhausted() -> None:
    attempts = 0

    def bad_request(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(400, json={"error": {"message": "Invalid model", "code": "bad_req"}})

    http = _mock_client(bad_request)
    async with OpenRouterClient(
        api_key="sk-or-test",
        max_retries=2,
        retry_backoff_seconds=0.0,
        http_client=http,
    ) as client:
        with pytest.raises(OpenRouterUpstreamError) as exc_info:
            await client.complete(
                model="invalid/model",
                messages=[ChatMessage(role="user", content="hi")],
            )
    await http.aclose()
    assert attempts == 1
    assert exc_info.value.status_code == 400
    assert "Invalid model" in exc_info.value.detail

    def always_429(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"error": {"message": "Too many requests"}})

    http_429 = _mock_client(always_429)
    async with OpenRouterClient(
        api_key="sk-or-test",
        max_retries=1,
        retry_backoff_seconds=0.0,
        http_client=http_429,
    ) as client:
        with pytest.raises(OpenRouterRateLimitError):
            await client.complete(
                model="openai/gpt-4o-mini",
                messages=[ChatMessage(role="user", content="hi")],
            )
    await http_429.aclose()


async def test_stream_complete_parses_sse_deltas_and_trailing_usage() -> None:
    chunk_1 = json.dumps(
        {
            "id": "1",
            "model": "anthropic/claude-3.7-sonnet",
            "choices": [{"delta": {"content": "Hello "}}],
        }
    )
    chunk_2 = json.dumps(
        {
            "id": "1",
            "model": "anthropic/claude-3.7-sonnet",
            "choices": [{"delta": {"content": "CanvasFlow"}, "finish_reason": "stop"}],
        }
    )
    chunk_3 = json.dumps(
        {
            "id": "1",
            "model": "anthropic/claude-3.7-sonnet",
            "choices": [],
            "usage": {
                "prompt_tokens": 40,
                "completion_tokens": 12,
                "total_tokens": 52,
                "cost": 0.0003,
            },
        }
    )
    sse_payload = (
        ": OPENROUTER PROCESSING\n\n"
        f"data: {chunk_1}\n\n"
        f"data: {chunk_2}\n\n"
        f"data: {chunk_3}\n\n"
        "data: [DONE]\n\n"
    ).encode()

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_payload,
        )

    http = _mock_client(handler)
    chunks = []
    async with OpenRouterClient(api_key="sk-or-test", http_client=http) as client:
        async for chunk in client.stream_complete(
            model="anthropic/claude-3.7-sonnet",
            messages=[ChatMessage(role="user", content="Hello")],
        ):
            chunks.append(chunk)
    await http.aclose()

    assert [c.delta for c in chunks] == ["Hello ", "CanvasFlow", ""]
    assert chunks[1].finish_reason == "stop"
    assert chunks[2].usage is not None
    assert chunks[2].usage.total_tokens == 52
    assert chunks[2].usage.estimated_cost_usd == pytest.approx(0.0003)


async def test_stream_complete_raises_on_inline_sse_error() -> None:
    sse_error = b'data: {"error":{"message":"Upstream overloaded","code":"overloaded"}}\n\n'

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=sse_error)

    http = _mock_client(handler)
    async with OpenRouterClient(api_key="sk-or-test", http_client=http) as client:
        with pytest.raises(OpenRouterUpstreamError) as exc_info:
            async for _chunk in client.stream_complete(
                model="openai/gpt-4o-mini",
                messages=[ChatMessage(role="user", content="Hello")],
            ):
                pass
    await http.aclose()

    assert exc_info.value.code == "overloaded"
    assert "Upstream overloaded" in exc_info.value.detail
