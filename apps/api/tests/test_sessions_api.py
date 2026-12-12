"""Integration tests for /api/sessions CRUD and /api/chat/stream persistence."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from app.ai import OpenRouterClient
from app.config import Settings
from app.db import SQLiteSessionStore
from app.main import create_app
from tests.conftest import RSAKeyPair


def test_sessions_endpoints_require_authentication(client: TestClient) -> None:
    assert client.get("/api/sessions").status_code == 401
    assert client.post("/api/sessions", json={}).status_code == 401


def test_sessions_crud_and_tenant_scoping(
    api_settings: Settings,
    token_factory: Callable[..., str],
    tmp_path: Path,
) -> None:
    db_path = str(tmp_path / "api_sessions.db")
    store = SQLiteSessionStore(db_path=db_path)
    app = create_app(settings=api_settings, session_store=store)
    test_client = TestClient(app)

    org_alpha_token = token_factory(org_id="org_alpha", sub="user_a")
    org_alpha_teammate = token_factory(org_id="org_alpha", sub="user_b")
    org_beta_token = token_factory(org_id="org_beta", sub="user_a")
    personal_token = token_factory(org_id=None, sub="user_a")

    # 1. Create session under org_alpha
    create_resp = test_client.post(
        "/api/sessions",
        headers={"Authorization": f"Bearer {org_alpha_token}"},
        json={
            "title": "Q4 Architecture Review",
            "workspaceId": "org_alpha",
            "selectedModel": "anthropic/claude-3.7-sonnet",
            "requireStructuredUi": True,
        },
    )
    assert create_resp.status_code == 201
    created = create_resp.json()
    session_id = created["id"]
    assert created["tenantId"] == "org_alpha"
    assert created["orgId"] == "org_alpha"
    assert created["userId"] == "user_a"
    assert created["title"] == "Q4 Architecture Review"

    # 2. Teammate in same org can list and read the session
    list_alpha = test_client.get(
        "/api/sessions",
        headers={"Authorization": f"Bearer {org_alpha_teammate}"},
    )
    assert list_alpha.status_code == 200
    assert list_alpha.json()["backend"] == "sqlite"
    assert [s["id"] for s in list_alpha.json()["sessions"]] == [session_id]

    # 3. Different org and personal mode cannot see or access org_alpha's session
    for isolated_token in (org_beta_token, personal_token):
        list_other = test_client.get(
            "/api/sessions",
            headers={"Authorization": f"Bearer {isolated_token}"},
        )
        assert list_other.status_code == 200
        assert list_other.json()["sessions"] == []

        get_other = test_client.get(
            f"/api/sessions/{session_id}",
            headers={"Authorization": f"Bearer {isolated_token}"},
        )
        assert get_other.status_code == 404

        patch_other = test_client.patch(
            f"/api/sessions/{session_id}",
            headers={"Authorization": f"Bearer {isolated_token}"},
            json={"title": "Hijacked"},
        )
        assert patch_other.status_code == 404

        delete_other = test_client.delete(
            f"/api/sessions/{session_id}",
            headers={"Authorization": f"Bearer {isolated_token}"},
        )
        assert delete_other.status_code == 404

    # 4. Reject attaching another tenant's R2 key
    bad_attach = test_client.patch(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {org_alpha_token}"},
        json={
            "attachments": [
                {
                    "id": "att_bad",
                    "key": "workspaces/org_beta/default/abc123def456-secret.csv",
                    "filename": "secret.csv",
                    "extension": ".csv",
                    "sizeBytes": 120,
                }
            ]
        },
    )
    assert bad_attach.status_code == 403

    # 5. Update title, model, and attachments in scope
    patch_ok = test_client.patch(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {org_alpha_token}"},
        json={
            "title": "Updated Review",
            "selectedModel": None,
            "attachments": [
                {
                    "id": "att_ok",
                    "key": "workspaces/org_alpha/default/abc123def456-metrics.csv",
                    "filename": "metrics.csv",
                    "extension": ".csv",
                    "sizeBytes": 512,
                }
            ],
        },
    )
    assert patch_ok.status_code == 200
    patched = patch_ok.json()
    assert patched["title"] == "Updated Review"
    assert patched["selectedModel"] is None
    assert patched["attachmentCount"] == 1

    # 6. Delete session in scope
    del_ok = test_client.delete(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {org_alpha_teammate}"},
    )
    assert del_ok.status_code == 200
    assert del_ok.json() == {"id": session_id, "deleted": True}
    assert (
        test_client.get(
            f"/api/sessions/{session_id}",
            headers={"Authorization": f"Bearer {org_alpha_token}"},
        ).status_code
        == 404
    )


def test_chat_stream_persists_turns_components_and_telemetry_to_session(
    rsa_keypair: RSAKeyPair,
    token_factory: Callable[..., str],
    tmp_path: Path,
) -> None:
    db_path = str(tmp_path / "chat_persist.db")

    card_json = json.dumps(
        {
            "id": "cmp_persisted_card",
            "type": "card",
            "title": "Persisted Insight",
            "props": {"body": "Saved to SQLite", "variant": "success"},
        }
    )
    stream_text = f"Overview:\n\n```openui\n{card_json}\n```\n\nSaved."

    def handler(request: httpx.Request) -> httpx.Response:
        body: dict[str, Any] = json.loads(request.content.decode("utf-8"))
        assert body["model"] == "anthropic/claude-3.7-sonnet"
        chunk_1 = json.dumps(
            {
                "id": "gen-persist-1",
                "model": "anthropic/claude-3.7-sonnet",
                "choices": [{"delta": {"content": stream_text}, "finish_reason": "stop"}],
            }
        )
        chunk_usage = json.dumps(
            {
                "id": "gen-persist-1",
                "model": "anthropic/claude-3.7-sonnet",
                "choices": [],
                "usage": {
                    "prompt_tokens": 100,
                    "completion_tokens": 60,
                    "total_tokens": 160,
                    "cost": 0.0012,
                },
            }
        )
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=f"data: {chunk_1}\n\ndata: {chunk_usage}\n\ndata: [DONE]\n\n".encode(),
        )

    settings = Settings(
        cors_origins=["http://localhost:3000"],
        clerk_jwt_key=rsa_keypair.public_pem,
        clerk_issuer="https://clerk.canvasflow.test",
        clerk_authorized_parties=["http://localhost:3000"],
        openrouter_api_key="sk-or-test",
        sqlite_db_path=db_path,
    )
    mock_http = httpx.AsyncClient(
        base_url="https://openrouter.ai/api/v1",
        transport=httpx.MockTransport(handler),
    )
    app = create_app(
        settings=settings,
        openrouter_client=OpenRouterClient(api_key="sk-or-test", http_client=mock_http),
    )
    test_client = TestClient(app)

    owner_token = token_factory(org_id=None, sub="user_solo")
    other_token = token_factory(org_id=None, sub="user_intruder")

    created = test_client.post(
        "/api/sessions",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={},
    ).json()
    session_id = created["id"]

    # Intruder cannot stream into owner's personal session
    forbidden_stream = test_client.post(
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {other_token}"},
        json={
            "sessionId": session_id,
            "messages": [{"role": "user", "content": "Attempt hijack"}],
        },
    )
    assert forbidden_stream.status_code == 404

    with test_client.stream(
        "POST",
        "/api/chat/stream",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={
            "sessionId": session_id,
            "model": "anthropic/claude-3.7-sonnet",
            "messages": [{"role": "user", "content": "Show persisted insight card"}],
        },
    ) as resp:
        assert resp.status_code == 200
        _ = resp.read()

    # Verify session was auto-titled and contains user + assistant turns and component
    reloaded = test_client.get(
        f"/api/sessions/{session_id}",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert reloaded.status_code == 200
    detail = reloaded.json()
    assert detail["title"] == "Show persisted insight card"
    assert detail["messageCount"] == 2
    assert detail["componentCount"] == 1
    assert detail["lastModel"] == "anthropic/claude-3.7-sonnet"
    assert detail["turns"][0]["role"] == "user"
    assert detail["turns"][0]["content"] == "Show persisted insight card"
    assert detail["turns"][1]["role"] == "assistant"
    assert "Overview:" in detail["turns"][1]["content"]
    assert detail["turns"][1]["componentIds"] == ["cmp_persisted_card"]
    assert detail["turns"][1]["telemetry"]["totalTokens"] == 160
    assert detail["components"][0]["id"] == "cmp_persisted_card"
