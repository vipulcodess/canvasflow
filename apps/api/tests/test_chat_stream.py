"""Integration tests for POST /api/chat/stream SSE endpoint."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from canvasflow_schemas import (
    ChartComponent,
    ComponentStreamEvent,
    DoneStreamEvent,
    ErrorStreamEvent,
    StreamEvent,
    TelemetryStreamEvent,
    TextDeltaEvent,
    parse_stream_event,
)
from fastapi.testclient import TestClient

from app.ai import OpenRouterClient
from app.config import Settings
from app.main import create_app
from app.storage import R2Client
from tests.conftest import RSAKeyPair


def _parse_sse_frames(raw_body: str) -> list[tuple[str | None, StreamEvent]]:
    frames: list[tuple[str | None, StreamEvent]] = []
    for raw_frame in raw_body.strip().split("\n\n"):
        if not raw_frame.strip():
            continue
        event_name: str | None = None
        data_lines: list[str] = []
        for line in raw_frame.splitlines():
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        assert data_lines, f"SSE frame missing data: {raw_frame!r}"
        parsed = parse_stream_event(json.loads("\n".join(data_lines)))
        frames.append((event_name, parsed))
    return frames


def test_chat_stream_requires_authentication(client: TestClient) -> None:
    response = client.post(
        "/api/chat/stream",
        json={"messages": [{"role": "user", "content": "Hello"}]},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Missing Authorization header"


def test_chat_stream_returns_503_when_openrouter_unconfigured(
    api_settings: Settings,
    token_factory: Callable[..., str],
) -> None:
    app = create_app(
        settings=api_settings,
        openrouter_client=OpenRouterClient(api_key=None),
    )
    test_client = TestClient(app)
    token = token_factory()

    response = test_client.post(
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={"messages": [{"role": "user", "content": "Hello"}]},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "OpenRouter API key is not configured"


def test_chat_stream_emits_text_component_telemetry_and_done_events(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
) -> None:
    captured_requests: list[dict[str, Any]] = []

    chart_payload = json.dumps(
        {
            "id": "cmp_stream_chart",
            "type": "chart",
            "title": "Token Throughput",
            "props": {
                "chartType": "line",
                "xKey": "step",
                "series": [{"key": "tps", "label": "Tokens / sec"}],
                "data": [{"step": "T1", "tps": 85}, {"step": "T2", "tps": 110}],
            },
        }
    )
    stream_text = f"Measuring throughput:\n\n```openui\n{chart_payload}\n```\n\nComplete."
    chunk_parts = [stream_text[i : i + 18] for i in range(0, len(stream_text), 18)]

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_requests.append(body)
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
                                "content": '{"tier": "reasoning", "reason": "Chart requested"}',
                            },
                        }
                    ],
                    "usage": {
                        "prompt_tokens": 50,
                        "completion_tokens": 12,
                        "total_tokens": 62,
                        "cost": 0.00001,
                    },
                },
            )

        sse_lines = []
        for idx, part in enumerate(chunk_parts):
            finish = "stop" if idx == len(chunk_parts) - 1 else None
            payload = {
                "id": "gen-stream-1",
                "model": "anthropic/claude-3.7-sonnet",
                "choices": [{"delta": {"content": part}, "finish_reason": finish}],
            }
            sse_lines.append(f"data: {json.dumps(payload)}\n\n")
        sse_lines.append(
            "data: "
            + json.dumps(
                {
                    "id": "gen-stream-1",
                    "model": "anthropic/claude-3.7-sonnet",
                    "choices": [],
                    "usage": {
                        "prompt_tokens": 200,
                        "completion_tokens": 90,
                        "total_tokens": 290,
                        "cost": 0.00195,
                    },
                }
            )
            + "\n\n"
        )
        sse_lines.append("data: [DONE]\n\n")
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content="".join(sse_lines).encode("utf-8"),
        )

    mock_http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-test",
    )
    openrouter = OpenRouterClient(api_key="sk-or-test", http_client=mock_http)
    app = create_app(settings=settings, openrouter_client=openrouter)
    test_client = TestClient(app)
    token = token_factory()

    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={"messages": [{"role": "user", "content": "Plot throughput chart"}]},
    ) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-cache, no-transform"
        assert response.headers["x-accel-buffering"] == "no"
        raw_sse = response.read().decode("utf-8")

    assert len(captured_requests) == 2
    assert captured_requests[0]["model"] == "google/gemini-2.0-flash-001"
    assert captured_requests[1]["model"] == "anthropic/claude-3.7-sonnet"
    assert captured_requests[1]["stream"] is True
    assert captured_requests[1]["messages"][0]["role"] == "system"
    assert "openui" in captured_requests[1]["messages"][0]["content"].lower()

    frames = _parse_sse_frames(raw_sse)
    events = [event for _name, event in frames]
    for event_name, event in frames:
        assert event_name == event.type

    text_events = [e for e in events if isinstance(e, TextDeltaEvent)]
    component_events = [e for e in events if isinstance(e, ComponentStreamEvent)]
    telemetry_events = [e for e in events if isinstance(e, TelemetryStreamEvent)]
    done_events = [e for e in events if isinstance(e, DoneStreamEvent)]

    combined_text = "".join(e.delta for e in text_events)
    assert "Measuring throughput:" in combined_text
    assert "Complete." in combined_text
    assert len(component_events) == 1
    assert isinstance(component_events[0].component, ChartComponent)
    assert component_events[0].component.id == "cmp_stream_chart"

    assert len(telemetry_events) == 1
    telemetry = telemetry_events[0].telemetry
    assert telemetry.model == "anthropic/claude-3.7-sonnet"
    assert telemetry.router_model == "google/gemini-2.0-flash-001"
    assert telemetry.prompt_tokens == 250
    assert telemetry.completion_tokens == 102
    assert telemetry.total_tokens == 352
    assert telemetry.estimated_cost_usd == pytest.approx(0.00196)

    assert len(done_events) == 1
    assert done_events[0].finish_reason == "stop"
    assert isinstance(events[-2], TelemetryStreamEvent)
    assert isinstance(events[-1], DoneStreamEvent)


def test_chat_stream_supports_override_camel_case_and_upstream_error_event(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
) -> None:
    captured_models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_models.append(body["model"])
        chunk_working = json.dumps(
            {
                "model": "deepseek/deepseek-r1",
                "choices": [{"delta": {"content": "Working..."}}],
            }
        )
        chunk_error = json.dumps(
            {"error": {"message": "Provider timeout", "code": "provider_timeout"}}
        )
        sse_body = f"data: {chunk_working}\n\ndata: {chunk_error}\n\n".encode()
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_body,
        )

    mock_http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-test",
    )
    openrouter = OpenRouterClient(api_key="sk-or-test", http_client=mock_http)
    app = create_app(settings=settings, openrouter_client=openrouter)
    test_client = TestClient(app)
    token = token_factory()

    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "messages": [{"role": "user", "content": "Generate diagram"}],
            "model": "deepseek/deepseek-r1",
            "requireStructuredUi": True,
            "maxTokens": 512,
        },
    ) as response:
        assert response.status_code == 200
        raw_sse = response.read().decode("utf-8")

    assert captured_models == ["deepseek/deepseek-r1"]
    frames = _parse_sse_frames(raw_sse)
    events = [event for _name, event in frames]

    assert any(isinstance(e, TextDeltaEvent) and e.delta == "Working..." for e in events)
    error_events = [e for e in events if isinstance(e, ErrorStreamEvent)]
    assert len(error_events) == 1
    assert error_events[0].message == "Provider timeout"
    assert error_events[0].code == "provider_timeout"
    assert isinstance(events[-1], DoneStreamEvent)
    assert events[-1].finish_reason == "error"


def test_chat_stream_injects_r2_attachment_context_and_enforces_tenant_scope(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
) -> None:
    captured_bodies: list[dict[str, Any]] = []
    object_key = "workspaces/org_2team456/default/abc123def456-metrics.csv"

    def openrouter_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_bodies.append(body)
        chunk = json.dumps(
            {
                "model": "anthropic/claude-3.7-sonnet",
                "choices": [{"delta": {"content": "Summary ready."}, "finish_reason": "stop"}],
            }
        )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=f"data: {chunk}\n\ndata: [DONE]\n\n".encode(),
        )

    def r2_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path.endswith(object_key):
            return httpx.Response(
                200,
                content=b"region,latency_ms\nus-east,42\neu-west,68\n",
                headers={"Content-Type": "text/csv"},
            )
        return httpx.Response(404)

    openrouter_http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(openrouter_handler),
    )
    r2_http = httpx.AsyncClient(transport=httpx.MockTransport(r2_handler))
    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-test",
    )
    r2_client = R2Client(
        account_id="acct-test",
        access_key_id="AKIA_TEST",
        secret_access_key="SECRET_TEST",
        bucket_name="canvasflow-context",
        http_client=r2_http,
    )
    app = create_app(
        settings=settings,
        openrouter_client=OpenRouterClient(api_key="sk-or-test", http_client=openrouter_http),
        r2_client=r2_client,
    )
    test_client = TestClient(app)

    owner_token = token_factory(org_id="org_2team456")
    other_token = token_factory(org_id="org_intruder")

    forbidden = test_client.post(
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {other_token}"},
        json={
            "messages": [{"role": "user", "content": "Read file"}],
            "attachmentKeys": [object_key],
        },
    )
    assert forbidden.status_code == 403

    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={
            "messages": [{"role": "user", "content": "Analyze metrics"}],
            "attachmentKeys": [object_key],
        },
    ) as response:
        assert response.status_code == 200
        raw_sse = response.read().decode("utf-8")

    assert len(captured_bodies) == 1
    assert captured_bodies[0]["model"] == "anthropic/claude-3.7-sonnet"
    joined_messages = "\n".join(msg["content"] for msg in captured_bodies[0]["messages"])
    assert "### Attachment: metrics.csv" in joined_messages
    assert "us-east,42" in joined_messages
    frames = _parse_sse_frames(raw_sse)
    assert any(isinstance(e, TextDeltaEvent) and e.delta == "Summary ready." for _, e in frames)
