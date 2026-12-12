"""Unit tests for SQLiteSessionStore, D1SessionStore, and tenant scoping."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import httpx
import pytest
from canvasflow_schemas import CardComponent, CardProps, TelemetryPayload

from app.config import Settings
from app.db import (
    D1SessionStore,
    SessionAttachment,
    SessionConfigError,
    SessionScope,
    SessionUpstreamError,
    SessionValidationError,
    SQLiteSessionStore,
    create_session_store,
)


async def test_sqlite_session_store_persists_across_reopen_and_upserts_components(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "nested" / "sessions.db"
    store = SQLiteSessionStore(db_path=str(db_file))
    scope = SessionScope(user_id="user_1", org_id="org_acme")

    created = await store.create_session(
        scope,
        workspace_id="analytics",
        selected_model="anthropic/claude-3.7-sonnet",
        attachments=[
            SessionAttachment(
                id="att_1",
                key="workspaces/org_acme/analytics/1234567890ab-data.csv",
                filename="data.csv",
                extension=".csv",
                size_bytes=256,
            )
        ],
    )
    assert created.title == "Untitled Session"
    assert created.tenant_id == "org_acme"
    assert created.org_id == "org_acme"
    assert created.user_id == "user_1"
    assert created.workspace_id == "analytics"
    assert created.attachment_count == 1

    await store.append_turn(
        scope,
        created.id,
        role="user",
        content="Analyze Q4 latency metrics from the attached CSV",
        auto_title_from_prompt="Analyze Q4 latency metrics from the attached CSV",
    )

    card_v1 = CardComponent(
        id="cmp_summary",
        type="card",
        title="Latency Summary",
        props=CardProps(body="Initial pass", variant="highlight"),
    )
    card_v2 = CardComponent(
        id="cmp_summary",
        type="card",
        title="Latency Summary (Updated)",
        props=CardProps(body="Final pass", variant="success"),
    )
    telemetry = TelemetryPayload(
        model="anthropic/claude-3.7-sonnet",
        router_model="google/gemini-2.0-flash-001",
        latency_ms=412.5,
        prompt_tokens=120,
        completion_tokens=45,
        total_tokens=165,
        estimated_cost_usd=0.0011,
    )

    await store.append_turn(
        scope,
        created.id,
        role="assistant",
        content="Here is the summary.",
        component_ids=["cmp_summary"],
        components=[card_v1],
        telemetry=telemetry,
    )
    await store.append_turn(
        scope,
        created.id,
        role="assistant",
        content="Refined summary.",
        component_ids=["cmp_summary"],
        components=[card_v2],
        telemetry=telemetry,
    )
    await store.aclose()

    # Reopen from disk to prove durability
    reopened = SQLiteSessionStore(db_path=str(db_file))
    loaded = await reopened.get_session(scope, created.id)
    assert loaded is not None
    assert loaded.title == "Analyze Q4 latency metrics from the attached CSV"
    assert loaded.message_count == 3
    assert loaded.component_count == 1
    assert loaded.last_model == "anthropic/claude-3.7-sonnet"
    assert len(loaded.turns) == 3
    assert loaded.turns[0].role == "user"
    assert loaded.turns[1].telemetry is not None
    assert loaded.turns[1].telemetry.total_tokens == 165
    assert loaded.components[0].title == "Latency Summary (Updated)"
    await reopened.aclose()


async def test_sqlite_session_store_enforces_strict_org_and_personal_isolation() -> None:
    store = SQLiteSessionStore(db_path=":memory:")
    org_alpha_member1 = SessionScope(user_id="user_a", org_id="org_alpha")
    org_alpha_member2 = SessionScope(user_id="user_b", org_id="org_alpha")
    org_beta_member = SessionScope(user_id="user_a", org_id="org_beta")
    personal_user_a = SessionScope(user_id="user_a", org_id=None)
    personal_user_b = SessionScope(user_id="user_b", org_id=None)

    org_session = await store.create_session(org_alpha_member1, title="Alpha Roadmap")
    personal_session = await store.create_session(personal_user_a, title="Personal Scratch")

    # Org teammate sees org session, not personal session
    alpha_list = await store.list_sessions(org_alpha_member2)
    assert [s.id for s in alpha_list] == [org_session.id]
    assert await store.get_session(org_alpha_member2, org_session.id) is not None
    assert await store.get_session(org_alpha_member2, personal_session.id) is None

    # Same user in different org sees neither
    assert await store.list_sessions(org_beta_member) == []
    assert await store.get_session(org_beta_member, org_session.id) is None

    # Same user in personal mode sees only personal session, not org session
    personal_list = await store.list_sessions(personal_user_a)
    assert [s.id for s in personal_list] == [personal_session.id]
    assert await store.get_session(personal_user_a, org_session.id) is None

    # Other personal user cannot access personal_user_a's session or delete it
    assert await store.list_sessions(personal_user_b) == []
    assert await store.delete_session(personal_user_b, personal_session.id) is False
    assert await store.delete_session(org_alpha_member2, org_session.id) is True
    assert await store.get_session(org_alpha_member1, org_session.id) is None
    await store.aclose()


async def test_sqlite_session_store_validates_identifiers() -> None:
    store = SQLiteSessionStore(db_path=":memory:")
    scope = SessionScope(user_id="user_1")
    with pytest.raises(SessionValidationError):
        await store.create_session(scope, workspace_id="../escape")
    with pytest.raises(SessionValidationError):
        await store.get_session(scope, "bad/id")
    await store.aclose()


async def test_d1_session_store_executes_cloudflare_d1_rest_queries() -> None:
    backing_conn = sqlite3.connect(":memory:")
    backing_conn.row_factory = sqlite3.Row
    captured_urls: list[str] = []

    def d1_handler(request: httpx.Request) -> httpx.Response:
        captured_urls.append(str(request.url))
        assert request.headers["authorization"] == "Bearer d1-secret-token"
        payload = json.loads(request.content.decode("utf-8"))
        sql = payload["sql"]
        params = tuple(payload.get("params") or [])
        with backing_conn:
            cursor = backing_conn.execute(sql, params)
            rows = [dict(row) for row in cursor.fetchall()] if cursor.description else []
        return httpx.Response(
            200,
            json={
                "success": True,
                "errors": [],
                "result": [{"results": rows, "success": True, "meta": {"changes": 1}}],
            },
        )

    mock_http = httpx.AsyncClient(transport=httpx.MockTransport(d1_handler))
    store = D1SessionStore(
        account_id="acct_123",
        database_id="db_456",
        api_token="d1-secret-token",
        http_client=mock_http,
    )
    scope = SessionScope(user_id="user_d1", org_id="org_d1")
    created = await store.create_session(scope, title="D1 Session")
    await store.append_turn(scope, created.id, role="user", content="Hello D1")
    listed = await store.list_sessions(scope)

    assert len(listed) == 1
    assert listed[0].title == "D1 Session"
    assert listed[0].message_count == 1
    assert all(
        url == "https://api.cloudflare.com/client/v4/accounts/acct_123/d1/database/db_456/query"
        for url in captured_urls
    )
    await store.aclose()
    await mock_http.aclose()
    backing_conn.close()


async def test_d1_session_store_raises_on_upstream_error() -> None:
    def failing_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"success": False, "errors": [{"message": "Internal"}]})

    mock_http = httpx.AsyncClient(transport=httpx.MockTransport(failing_handler))
    store = D1SessionStore(
        account_id="acct_1",
        database_id="db_1",
        api_token="tok_1",
        http_client=mock_http,
    )
    with pytest.raises(SessionUpstreamError):
        await store.list_sessions(SessionScope(user_id="user_1"))
    await mock_http.aclose()


def test_create_session_store_selects_sqlite_or_d1() -> None:
    sqlite_store = create_session_store(Settings())
    assert isinstance(sqlite_store, SQLiteSessionStore)

    d1_store = create_session_store(
        Settings(
            d1_account_id="acct",
            d1_database_id="db",
            d1_api_token="tok",
        )
    )
    assert isinstance(d1_store, D1SessionStore)

    with pytest.raises(SessionConfigError):
        create_session_store(Settings(session_db_backend="d1"))
