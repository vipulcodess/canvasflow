"""End-to-end integration tests for FastAPI SSE streaming, schema validation, R2, and sessions."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from canvasflow_schemas import (
    CardComponent,
    ChartComponent,
    CodeBlockComponent,
    ComponentStreamEvent,
    DiagramComponent,
    DoneStreamEvent,
    ErrorStreamEvent,
    StreamEvent,
    TableComponent,
    TelemetryStreamEvent,
    TextDeltaEvent,
    parse_stream_event,
    parse_ui_component,
)
from fastapi.testclient import TestClient

from app.ai import OpenRouterClient
from app.config import Settings
from app.main import create_app
from app.storage import R2Client
from tests.conftest import RSAKeyPair

FIXTURES_PATH = (
    Path(__file__).resolve().parents[3]
    / "packages"
    / "schemas"
    / "tests"
    / "fixtures"
    / "openui_samples.json"
)


def _parse_raw_sse_frames(raw_body: str) -> list[tuple[str | None, dict[str, Any], StreamEvent]]:
    frames: list[tuple[str | None, dict[str, Any], StreamEvent]] = []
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
        assert data_lines, f"SSE frame missing data payload: {raw_frame!r}"
        raw_json = json.loads("\n".join(data_lines))
        parsed = parse_stream_event(raw_json)
        frames.append((event_name, raw_json, parsed))
    return frames


def _make_r2_client(store: dict[str, tuple[bytes, str]]) -> R2Client:
    def handler(request: httpx.Request) -> httpx.Response:
        key = request.url.path.split("/", 2)[2]
        if request.method == "PUT":
            store[key] = (request.content, request.headers.get("content-type", "text/plain"))
            return httpx.Response(200, headers={"ETag": '"e2e-etag-1"'})
        if request.method == "GET":
            if key not in store:
                return httpx.Response(404)
            data, ctype = store[key]
            return httpx.Response(200, content=data, headers={"Content-Type": ctype})
        if request.method == "DELETE":
            store.pop(key, None)
            return httpx.Response(204)
        return httpx.Response(405)

    return R2Client(
        account_id="acct-e2e",
        access_key_id="AKIA_E2E",
        secret_access_key="SECRET_E2E",
        bucket_name="canvasflow-e2e",
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )


def _chunk_openrouter_sse(
    content: str,
    *,
    model: str,
    chunk_size: int = 19,
    prompt_tokens: int = 240,
    completion_tokens: int = 180,
    cost: float = 0.00342,
) -> bytes:
    parts = [content[i : i + chunk_size] for i in range(0, len(content), chunk_size)]
    lines: list[str] = []
    for idx, part in enumerate(parts):
        finish = "stop" if idx == len(parts) - 1 else None
        payload = {
            "id": "gen-e2e-1",
            "model": model,
            "choices": [{"delta": {"content": part}, "finish_reason": finish}],
        }
        lines.append(f"data: {json.dumps(payload)}\n\n")

    lines.append(
        "data: "
        + json.dumps(
            {
                "id": "gen-e2e-1",
                "model": model,
                "choices": [],
                "usage": {
                    "prompt_tokens": prompt_tokens,
                    "completion_tokens": completion_tokens,
                    "total_tokens": prompt_tokens + completion_tokens,
                    "cost": cost,
                },
            }
        )
        + "\n\n"
    )
    lines.append("data: [DONE]\n\n")
    return "".join(lines).encode("utf-8")


def test_e2e_authenticated_stream_all_components_wire_contract_and_persistence(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
    tmp_path: Path,
) -> None:
    r2_store: dict[str, tuple[bytes, str]] = {}
    captured_openrouter_requests: list[dict[str, Any]] = []

    chart_obj = {
        "id": "cmp_e2e_chart",
        "type": "chart",
        "title": "Regional Latency",
        "description": "Measured from attached CSV",
        "props": {
            "chartType": "bar",
            "xKey": "region",
            "series": [{"key": "p95Ms", "label": "P95 Latency (ms)", "color": "#6366f1"}],
            "data": [
                {"region": "us-east", "p95Ms": 42},
                {"region": "eu-west", "p95Ms": 68},
            ],
            "xLabel": "Region",
            "yLabel": "Milliseconds",
            "showLegend": True,
            "stacked": False,
        },
    }
    table_obj = {
        "id": "cmp_e2e_table",
        "type": "table",
        "title": "Service Benchmarks",
        "props": {
            "columns": [
                {"key": "region", "label": "Region", "type": "text", "sortable": True},
                {"key": "p95Ms", "label": "P95 (ms)", "type": "number", "sortable": True},
                {"key": "healthy", "label": "Healthy", "type": "boolean"},
            ],
            "rows": [
                {"region": "us-east", "p95Ms": 42, "healthy": True},
                {"region": "eu-west", "p95Ms": 68, "healthy": True},
            ],
            "editable": True,
            "exportable": True,
            "caption": "Live regional metrics",
        },
    }
    card_obj = {
        "id": "cmp_e2e_card",
        "type": "card",
        "title": "SLA Summary",
        "props": {
            "subtitle": "Last 24h",
            "body": "All regions remain within the 100ms P95 SLA budget.",
            "variant": "success",
            "badge": "Healthy",
            "metrics": [{"label": "Global P95", "value": "55 ms", "delta": "-8%", "trend": "down"}],
            "tags": ["sla", "latency"],
            "actions": [{"label": "Inspect Traces", "actionId": "open_telemetry"}],
        },
    }
    diagram_obj = {
        "id": "cmp_e2e_diagram",
        "type": "diagram",
        "title": "Edge Routing Topology",
        "props": {
            "format": "mermaid",
            "direction": "LR",
            "code": "flowchart LR\n  Edge --> US[us-east]\n  Edge --> EU[eu-west]",
            "caption": "Traffic split",
        },
    }
    code_obj = {
        "id": "cmp_e2e_code",
        "type": "code",
        "title": "SLA Check Query",
        "props": {
            "language": "sql",
            "filename": "sla_check.sql",
            "code": "SELECT region, p95_ms\nFROM metrics\nWHERE p95_ms < 100;",
            "highlightLines": [1, 3],
            "showLineNumbers": True,
            "executable": False,
        },
    }
    invalid_openui = {"id": "", "type": "carousel", "title": "Invalid", "props": {}}

    llm_output = (
        "Analyzing your attached CSV metrics.\n\n"
        f"```openui\n{json.dumps([chart_obj, table_obj])}\n```\n\n"
        "Summary status:\n"
        f"```canvasflow\n{json.dumps(card_obj)}\n```\n\n"
        f"```json\n{json.dumps(diagram_obj)}\n```\n\n"
        f"```openui\n{json.dumps(code_obj)}\n```\n\n"
        f"```openui\n{json.dumps(invalid_openui)}\n```\n\n"
        "Report complete."
    )

    def openrouter_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        captured_openrouter_requests.append(body)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_chunk_openrouter_sse(
                llm_output,
                model="anthropic/claude-3.7-sonnet",
                chunk_size=17,
            ),
        )

    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-e2e",
        sqlite_db_path=str(tmp_path / "e2e_sessions.db"),
    )
    app = create_app(
        settings=settings,
        openrouter_client=OpenRouterClient(
            api_key="sk-or-e2e",
            http_client=httpx.AsyncClient(
                base_url="https://openrouter.ai/api/v1",
                transport=httpx.MockTransport(openrouter_handler),
            ),
        ),
        r2_client=_make_r2_client(r2_store),
    )
    test_client = TestClient(app)
    token = token_factory(org_id="org_e2e_team", sub="user_e2e_1")

    # 1. Upload CSV context to R2
    upload_resp = test_client.post(
        "/api/files/upload",
        headers={"Authorization": f"Bearer {token}"},
        data={"workspaceId": "org_e2e_team"},
        files={"file": ("regions.csv", b"region,p95_ms\nus-east,42\neu-west,68\n", "text/csv")},
    )
    assert upload_resp.status_code == 201
    uploaded = upload_resp.json()
    assert uploaded["key"].startswith("workspaces/org_e2e_team/org_e2e_team/")

    # 2. Create session with attachment
    session_resp = test_client.post(
        "/api/sessions",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "workspaceId": "org_e2e_team",
            "requireStructuredUi": True,
            "attachments": [
                {
                    "id": uploaded["fileId"],
                    "key": uploaded["key"],
                    "filename": uploaded["filename"],
                    "extension": uploaded["extension"],
                    "sizeBytes": uploaded["sizeBytes"],
                    "downloadUrl": uploaded["downloadUrl"],
                    "preview": uploaded["preview"],
                }
            ],
        },
    )
    assert session_resp.status_code == 201
    session_id = session_resp.json()["id"]

    # 3. Stream chat response with attachment context + session persistence
    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "sessionId": session_id,
            "workspaceId": "org_e2e_team",
            "requireStructuredUi": True,
            "hasAttachments": True,
            "attachmentKeys": [uploaded["key"]],
            "messages": [{"role": "user", "content": "Analyze regional latency from CSV"}],
        },
    ) as stream_resp:
        assert stream_resp.status_code == 200
        assert stream_resp.headers["content-type"].startswith("text/event-stream")
        raw_sse = stream_resp.read().decode("utf-8")

    # Attachments force reasoning tier directly without extra router call
    assert len(captured_openrouter_requests) == 1
    assert captured_openrouter_requests[0]["model"] == "anthropic/claude-3.7-sonnet"
    prompt_blob = "\n".join(m["content"] for m in captured_openrouter_requests[0]["messages"])
    assert "### Attachment: regions.csv" in prompt_blob
    assert "us-east,42" in prompt_blob

    frames = _parse_raw_sse_frames(raw_sse)
    events = [parsed for _name, _raw, parsed in frames]

    # Verify every SSE event name matches payload.type and telemetry/done wire keys use camelCase
    for event_name, raw_json, parsed in frames:
        assert event_name == parsed.type
        if parsed.type == "telemetry":
            assert set(raw_json["telemetry"].keys()) >= {
                "model",
                "latencyMs",
                "promptTokens",
                "completionTokens",
                "totalTokens",
                "estimatedCostUsd",
            }
        elif parsed.type == "done":
            assert "finishReason" in raw_json

    component_events = [e for e in events if isinstance(e, ComponentStreamEvent)]
    assert [e.component.id for e in component_events] == [
        "cmp_e2e_chart",
        "cmp_e2e_table",
        "cmp_e2e_card",
        "cmp_e2e_diagram",
        "cmp_e2e_code",
    ]
    assert isinstance(component_events[0].component, ChartComponent)
    assert isinstance(component_events[1].component, TableComponent)
    assert isinstance(component_events[2].component, CardComponent)
    assert isinstance(component_events[3].component, DiagramComponent)
    assert isinstance(component_events[4].component, CodeBlockComponent)

    # Verify camelCase wire formatting on component props
    raw_chart = next(
        raw["component"]
        for _n, raw, parsed in frames
        if isinstance(parsed, ComponentStreamEvent) and parsed.component.id == "cmp_e2e_chart"
    )
    assert raw_chart["props"]["chartType"] == "bar"
    assert raw_chart["props"]["xKey"] == "region"
    assert raw_chart["props"]["showLegend"] is True

    raw_code = next(
        raw["component"]
        for _n, raw, parsed in frames
        if isinstance(parsed, ComponentStreamEvent) and parsed.component.id == "cmp_e2e_code"
    )
    assert raw_code["props"]["highlightLines"] == [1, 3]
    assert raw_code["props"]["showLineNumbers"] is True

    # Invalid OpenUI fenced block must fall back to text_delta rather than emitting a component
    combined_text = "".join(e.delta for e in events if isinstance(e, TextDeltaEvent))
    assert "Analyzing your attached CSV metrics." in combined_text
    assert '"carousel"' in combined_text
    assert "Report complete." in combined_text

    telemetry_events = [e for e in events if isinstance(e, TelemetryStreamEvent)]
    assert len(telemetry_events) == 1
    assert telemetry_events[0].telemetry.total_tokens == 420
    assert telemetry_events[0].telemetry.estimated_cost_usd == pytest.approx(0.00342)
    assert isinstance(events[-2], TelemetryStreamEvent)
    assert isinstance(events[-1], DoneStreamEvent)
    assert events[-1].finish_reason == "stop"

    # 4. Reload persisted session and validate every stored component against schemas
    reloaded_resp = test_client.get(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert reloaded_resp.status_code == 200
    reloaded = reloaded_resp.json()
    assert reloaded["title"] == "Analyze regional latency from CSV"
    assert reloaded["messageCount"] == 2
    assert reloaded["componentCount"] == 5
    assert reloaded["turns"][1]["componentIds"] == [
        "cmp_e2e_chart",
        "cmp_e2e_table",
        "cmp_e2e_card",
        "cmp_e2e_diagram",
        "cmp_e2e_code",
    ]
    validated_persisted = [parse_ui_component(item) for item in reloaded["components"]]
    assert [c.type for c in validated_persisted] == ["chart", "table", "card", "diagram", "code"]

    # 5. Simulate interactive frontend table edit persisted via PATCH /api/sessions/{id}
    edited_components = list(reloaded["components"])
    edited_components[1]["props"]["rows"][0]["p95Ms"] = 39
    patch_resp = test_client.patch(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {token}"},
        json={"components": edited_components},
    )
    assert patch_resp.status_code == 200
    patched_table = parse_ui_component(patch_resp.json()["components"][1])
    assert isinstance(patched_table, TableComponent)
    assert patched_table.props.rows[0]["p95Ms"] == 39


def test_e2e_shared_openui_fixtures_stream_and_reject_invalid_blocks(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
) -> None:
    fixtures: dict[str, list[dict[str, Any]]] = json.loads(
        FIXTURES_PATH.read_text(encoding="utf-8")
    )

    valid_blocks = "\n\n".join(
        f"```openui\n{json.dumps(item)}\n```" for item in fixtures["validComponents"]
    )
    invalid_blocks = "\n\n".join(
        f"```openui\n{json.dumps(item)}\n```" for item in fixtures["invalidComponents"]
    )
    stream_body = f"Fixtures start:\n\n{valid_blocks}\n\n{invalid_blocks}\n\nFixtures end."

    def openrouter_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=_chunk_openrouter_sse(
                stream_body,
                model="anthropic/claude-3.7-sonnet",
                chunk_size=13,
            ),
        )

    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-fixture",
    )
    app = create_app(
        settings=settings,
        openrouter_client=OpenRouterClient(
            api_key="sk-or-fixture",
            http_client=httpx.AsyncClient(
                base_url="https://openrouter.ai/api/v1",
                transport=httpx.MockTransport(openrouter_handler),
            ),
        ),
    )
    test_client = TestClient(app)
    token = token_factory()

    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "model": "anthropic/claude-3.7-sonnet",
            "messages": [{"role": "user", "content": "Emit shared fixture suite"}],
        },
    ) as resp:
        assert resp.status_code == 200
        raw_sse = resp.read().decode("utf-8")

    frames = _parse_raw_sse_frames(raw_sse)
    events = [parsed for _n, _raw, parsed in frames]

    emitted_components = [
        e.component for e in events if isinstance(e, ComponentStreamEvent)
    ]
    expected_ids = [item["id"] for item in fixtures["validComponents"]]
    assert [c.id for c in emitted_components] == expected_ids

    # None of the invalid fixture IDs may ever be emitted as ComponentStreamEvent
    invalid_ids = {item["id"] for item in fixtures["invalidComponents"] if item["id"]}
    assert invalid_ids.isdisjoint({c.id for c in emitted_components})

    combined_text = "".join(e.delta for e in events if isinstance(e, TextDeltaEvent))
    assert "cmp_bad_type" in combined_text
    assert "cmp_bad_chart" in combined_text


def test_e2e_multi_turn_stream_error_recovery_preserves_prior_session_state(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
    tmp_path: Path,
) -> None:
    turn_counter = 0

    def openrouter_handler(_request: httpx.Request) -> httpx.Response:
        nonlocal turn_counter
        turn_counter += 1
        if turn_counter == 1:
            card = {
                "id": "cmp_turn1_card",
                "type": "card",
                "title": "Turn 1 Card",
                "props": {"body": "Initial success", "variant": "success"},
            }
            content = f"Turn 1 ok.\n```openui\n{json.dumps(card)}\n```\n"
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                content=_chunk_openrouter_sse(
                    content,
                    model="google/gemini-2.0-flash-001",
                    prompt_tokens=60,
                    completion_tokens=40,
                    cost=0.0001,
                ),
            )

        partial_chart = {
            "id": "cmp_turn2_chart",
            "type": "chart",
            "title": "Partial Chart",
            "props": {
                "chartType": "line",
                "xKey": "t",
                "series": [{"key": "v", "label": "V"}],
                "data": [{"t": "1", "v": 10}],
            },
        }
        partial_content = (
            f"Starting turn 2...\n```openui\n{json.dumps(partial_chart)}\n```\n"
        )
        chunk_ok = json.dumps(
            {
                "model": "anthropic/claude-3.7-sonnet",
                "choices": [{"delta": {"content": partial_content}}],
            }
        )
        chunk_err = json.dumps(
            {"error": {"message": "Upstream provider overloaded", "code": "503"}}
        )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=f"data: {chunk_ok}\n\ndata: {chunk_err}\n\n".encode(),
        )

    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-e2e",
        sqlite_db_path=str(tmp_path / "e2e_recovery.db"),
    )
    app = create_app(
        settings=settings,
        openrouter_client=OpenRouterClient(
            api_key="sk-or-e2e",
            http_client=httpx.AsyncClient(
                base_url="https://openrouter.ai/api/v1",
                transport=httpx.MockTransport(openrouter_handler),
            ),
        ),
    )
    test_client = TestClient(app)
    token = token_factory(org_id=None, sub="user_e2e_recovery")

    session_id = test_client.post(
        "/api/sessions",
        headers={"Authorization": f"Bearer {token}"},
        json={},
    ).json()["id"]

    # Turn 1 succeeds
    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "sessionId": session_id,
            "model": "google/gemini-2.0-flash-001",
            "messages": [{"role": "user", "content": "First check"}],
        },
    ) as resp1:
        assert resp1.status_code == 200
        _ = resp1.read()

    # Turn 2 emits a partial chart then hits an upstream error
    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "sessionId": session_id,
            "model": "anthropic/claude-3.7-sonnet",
            "messages": [
                {"role": "user", "content": "First check"},
                {"role": "assistant", "content": "Turn 1 ok."},
                {"role": "user", "content": "Plot chart"},
            ],
        },
    ) as resp2:
        assert resp2.status_code == 200
        raw_sse2 = resp2.read().decode("utf-8")

    events2 = [parsed for _n, _raw, parsed in _parse_raw_sse_frames(raw_sse2)]
    assert any(
        isinstance(e, ComponentStreamEvent) and e.component.id == "cmp_turn2_chart"
        for e in events2
    )
    err_events = [e for e in events2 if isinstance(e, ErrorStreamEvent)]
    assert len(err_events) == 1
    assert err_events[0].message == "Upstream provider overloaded"
    assert isinstance(events2[-1], DoneStreamEvent)
    assert events2[-1].finish_reason == "error"

    detail = test_client.get(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {token}"},
    ).json()
    assert detail["messageCount"] == 4
    assert detail["componentCount"] == 2
    assert detail["turns"][1]["componentIds"] == ["cmp_turn1_card"]
    assert detail["turns"][3]["componentIds"] == ["cmp_turn2_chart"]
    assert detail["turns"][3]["error"] == "Upstream provider overloaded"
