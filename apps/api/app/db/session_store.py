"""SQLite and Cloudflare D1 session persistence stores."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import uuid
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, cast

import httpx
from canvasflow_schemas import TelemetryPayload, UIComponent, parse_ui_component
from pydantic import TypeAdapter

from app.db.models import (
    DEFAULT_SESSION_TITLE,
    SessionAttachment,
    SessionConfigError,
    SessionScope,
    SessionStoreError,
    SessionTurnRecord,
    SessionUpstreamError,
    WorkspaceSessionDetail,
    WorkspaceSessionSummary,
    derive_session_title,
    normalize_workspace_id,
    validate_session_id,
)

if TYPE_CHECKING:
    from app.config import Settings

_ATTACHMENT_LIST_ADAPTER = TypeAdapter(list[SessionAttachment])
_STR_LIST_ADAPTER = TypeAdapter(list[str])

_MIGRATIONS_SQL_PATH = (
    Path(__file__).resolve().parents[2] / "migrations" / "001_workspace_sessions.sql"
)

_FALLBACK_SCHEMA_STATEMENTS: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS workspace_sessions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        org_id TEXT,
        user_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        title TEXT NOT NULL DEFAULT 'Untitled Session',
        selected_model TEXT,
        require_structured_ui INTEGER NOT NULL DEFAULT 1,
        attachments_json TEXT NOT NULL DEFAULT '[]',
        last_model TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """.strip(),
    """
    CREATE INDEX IF NOT EXISTS idx_workspace_sessions_org_updated
        ON workspace_sessions (org_id, updated_at DESC)
    """.strip(),
    """
    CREATE INDEX IF NOT EXISTS idx_workspace_sessions_user_updated
        ON workspace_sessions (user_id, updated_at DESC)
    """.strip(),
    """
    CREATE TABLE IF NOT EXISTS session_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
        content TEXT NOT NULL DEFAULT '',
        component_ids_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        telemetry_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES workspace_sessions(id) ON DELETE CASCADE
    )
    """.strip(),
    """
    CREATE INDEX IF NOT EXISTS idx_session_messages_session_seq
        ON session_messages (session_id, seq ASC)
    """.strip(),
    """
    CREATE TABLE IF NOT EXISTS session_components (
        session_id TEXT NOT NULL,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        component_type TEXT NOT NULL,
        component_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_id, id),
        FOREIGN KEY (session_id) REFERENCES workspace_sessions(id) ON DELETE CASCADE
    )
    """.strip(),
    """
    CREATE INDEX IF NOT EXISTS idx_session_components_session_seq
        ON session_components (session_id, seq ASC)
    """.strip(),
)


def _load_schema_statements() -> tuple[str, ...]:
    if _MIGRATIONS_SQL_PATH.exists():
        raw = _MIGRATIONS_SQL_PATH.read_text(encoding="utf-8")
        lines = [line for line in raw.splitlines() if not line.lstrip().startswith("--")]
        cleaned = "\n".join(lines)
        statements = tuple(stmt.strip() for stmt in cleaned.split(";") if stmt.strip())
        if statements:
            return statements
    return _FALLBACK_SCHEMA_STATEMENTS


SCHEMA_STATEMENTS: tuple[str, ...] = _load_schema_statements()

SqlParam = str | int | float | None
SqlStatement = tuple[str, Sequence[SqlParam]]


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _iso_now() -> str:
    return _utc_now().isoformat()


def _parse_datetime(value: object) -> datetime:
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)
    if isinstance(value, str) and value.strip():
        parsed = datetime.fromisoformat(value.strip())
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)
    return _utc_now()


def _normalize_title(title: str | None) -> str:
    if title is None:
        return DEFAULT_SESSION_TITLE
    collapsed = " ".join(title.split()).strip()
    if not collapsed:
        return DEFAULT_SESSION_TITLE
    return collapsed[:120]


def _serialize_attachments(attachments: Sequence[SessionAttachment]) -> str:
    return json.dumps(
        [item.model_dump(mode="json", by_alias=True) for item in attachments],
        separators=(",", ":"),
    )


def _deserialize_attachments(raw: object) -> list[SessionAttachment]:
    if not isinstance(raw, str) or not raw.strip():
        return []
    return _ATTACHMENT_LIST_ADAPTER.validate_json(raw)


def _deserialize_component_ids(raw: object) -> list[str]:
    if not isinstance(raw, str) or not raw.strip():
        return []
    return _STR_LIST_ADAPTER.validate_json(raw)


def _deserialize_telemetry(raw: object) -> TelemetryPayload | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    return TelemetryPayload.model_validate_json(raw)


def _deserialize_component(raw: object) -> UIComponent:
    if not isinstance(raw, str) or not raw.strip():
        raise SessionStoreError("Corrupted component payload in session store")
    return parse_ui_component(json.loads(raw))


class BaseSQLSessionStore(ABC):
    """Shared SQL implementation for SQLite and Cloudflare D1 session persistence."""

    backend_name: str

    def __init__(self) -> None:
        self._initialized = False
        self._init_lock = asyncio.Lock()

    @abstractmethod
    async def _execute_schema(self, statements: Sequence[str]) -> None:
        """Apply idempotent DDL statements."""

    @abstractmethod
    async def _query_all(
        self, sql: str, params: Sequence[SqlParam] = ()
    ) -> list[dict[str, Any]]:
        """Execute a SELECT query and return rows as dictionaries."""

    @abstractmethod
    async def _execute_batch(self, statements: Sequence[SqlStatement]) -> None:
        """Execute one or more write SQL statements atomically where supported."""

    @abstractmethod
    async def aclose(self) -> None:
        """Release underlying connections or HTTP clients."""

    async def initialize(self) -> None:
        """Ensure workspace session tables and indexes exist."""
        if self._initialized:
            return
        async with self._init_lock:
            if self._initialized:
                return
            await self._execute_schema(SCHEMA_STATEMENTS)
            self._initialized = True

    async def _query_one(
        self, sql: str, params: Sequence[SqlParam] = ()
    ) -> dict[str, Any] | None:
        rows = await self._query_all(sql, params)
        return rows[0] if rows else None

    async def list_sessions(
        self,
        scope: SessionScope,
        *,
        workspace_id: str | None = None,
        limit: int = 50,
    ) -> list[WorkspaceSessionSummary]:
        """List workspace sessions scoped by Clerk org_id or personal user_id."""
        await self.initialize()
        predicate, params = scope.sql_predicate("s")
        filters = [predicate]
        if workspace_id is not None and workspace_id.strip():
            normalized_ws = normalize_workspace_id(workspace_id)
            filters.append("s.workspace_id = ?")
            params.append(normalized_ws)

        capped_limit = max(1, min(limit, 200))
        where_sql = " AND ".join(filters)
        sql = f"""
            SELECT
                s.id,
                s.title,
                s.workspace_id,
                s.tenant_id,
                s.org_id,
                s.user_id,
                s.selected_model,
                s.require_structured_ui,
                s.attachments_json,
                s.last_model,
                s.created_at,
                s.updated_at,
                (SELECT COUNT(*) FROM session_messages m WHERE m.session_id = s.id)
                    AS message_count,
                (SELECT COUNT(*) FROM session_components c WHERE c.session_id = s.id)
                    AS component_count
            FROM workspace_sessions s
            WHERE {where_sql}
            ORDER BY s.updated_at DESC
            LIMIT ?
        """
        rows = await self._query_all(sql, [*params, capped_limit])
        return [self._row_to_summary(row) for row in rows]

    async def create_session(
        self,
        scope: SessionScope,
        *,
        title: str | None = None,
        workspace_id: str | None = None,
        selected_model: str | None = None,
        require_structured_ui: bool = True,
        attachments: Sequence[SessionAttachment] = (),
    ) -> WorkspaceSessionDetail:
        """Create a new workspace session scoped by Clerk org_id or user_id."""
        await self.initialize()
        session_id = f"sess_{uuid.uuid4().hex[:16]}"
        normalized_ws = normalize_workspace_id(workspace_id)
        normalized_title = _normalize_title(title)
        normalized_model = (
            selected_model.strip() if selected_model and selected_model.strip() else None
        )
        now_iso = _iso_now()
        attachments_json = _serialize_attachments(attachments)

        await self._execute_batch(
            [
                (
                    """
                    INSERT INTO workspace_sessions (
                        id,
                        tenant_id,
                        org_id,
                        user_id,
                        workspace_id,
                        title,
                        selected_model,
                        require_structured_ui,
                        attachments_json,
                        last_model,
                        created_at,
                        updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        session_id,
                        scope.tenant_id,
                        scope.org_id,
                        scope.user_id,
                        normalized_ws,
                        normalized_title,
                        normalized_model,
                        1 if require_structured_ui else 0,
                        attachments_json,
                        None,
                        now_iso,
                        now_iso,
                    ],
                )
            ]
        )
        detail = await self.get_session(scope, session_id)
        if detail is None:
            raise SessionStoreError("Failed to reload newly created workspace session")
        return detail

    async def get_session(
        self,
        scope: SessionScope,
        session_id: str,
    ) -> WorkspaceSessionDetail | None:
        """Load a single workspace session with turns and components if in scope."""
        await self.initialize()
        validated_id = validate_session_id(session_id)
        predicate, scope_params = scope.sql_predicate("s")
        session_row = await self._query_one(
            f"""
            SELECT
                s.id,
                s.title,
                s.workspace_id,
                s.tenant_id,
                s.org_id,
                s.user_id,
                s.selected_model,
                s.require_structured_ui,
                s.attachments_json,
                s.last_model,
                s.created_at,
                s.updated_at
            FROM workspace_sessions s
            WHERE s.id = ? AND {predicate}
            """,
            [validated_id, *scope_params],
        )
        if session_row is None:
            return None

        message_rows = await self._query_all(
            """
            SELECT
                id,
                role,
                content,
                component_ids_json,
                error,
                telemetry_json,
                created_at
            FROM session_messages
            WHERE session_id = ?
            ORDER BY seq ASC, created_at ASC
            """,
            [validated_id],
        )
        component_rows = await self._query_all(
            """
            SELECT component_json
            FROM session_components
            WHERE session_id = ?
            ORDER BY seq ASC, created_at ASC
            """,
            [validated_id],
        )

        attachments = _deserialize_attachments(session_row.get("attachments_json"))
        turns = [
            SessionTurnRecord(
                id=str(row["id"]),
                role=cast(Literal["system", "user", "assistant", "tool"], str(row["role"])),
                content=str(row.get("content") or ""),
                component_ids=_deserialize_component_ids(row.get("component_ids_json")),
                error=str(row["error"]) if row.get("error") is not None else None,
                telemetry=_deserialize_telemetry(row.get("telemetry_json")),
                created_at=_parse_datetime(row.get("created_at")),
            )
            for row in message_rows
        ]
        components = [_deserialize_component(row.get("component_json")) for row in component_rows]

        return WorkspaceSessionDetail(
            id=str(session_row["id"]),
            title=str(session_row["title"]),
            workspace_id=str(session_row["workspace_id"]),
            tenant_id=str(session_row["tenant_id"]),
            org_id=str(session_row["org_id"]) if session_row.get("org_id") is not None else None,
            user_id=str(session_row["user_id"]),
            selected_model=(
                str(session_row["selected_model"])
                if session_row.get("selected_model") is not None
                else None
            ),
            require_structured_ui=bool(int(session_row.get("require_structured_ui") or 0)),
            message_count=len(turns),
            component_count=len(components),
            attachment_count=len(attachments),
            last_model=(
                str(session_row["last_model"])
                if session_row.get("last_model") is not None
                else None
            ),
            created_at=_parse_datetime(session_row.get("created_at")),
            updated_at=_parse_datetime(session_row.get("updated_at")),
            attachments=attachments,
            turns=turns,
            components=components,
        )

    async def update_session(
        self,
        scope: SessionScope,
        session_id: str,
        *,
        title: str | None = None,
        update_title: bool = False,
        selected_model: str | None = None,
        update_selected_model: bool = False,
        require_structured_ui: bool | None = None,
        attachments: Sequence[SessionAttachment] | None = None,
        turns: Sequence[SessionTurnRecord] | None = None,
        components: Sequence[UIComponent] | None = None,
    ) -> WorkspaceSessionDetail | None:
        """Update session metadata or replace turns/components inside the tenant scope."""
        await self.initialize()
        existing = await self.get_session(scope, session_id)
        if existing is None:
            return None

        now_iso = _iso_now()
        set_clauses: list[str] = ["updated_at = ?"]
        update_params: list[SqlParam] = [now_iso]

        if update_title:
            set_clauses.append("title = ?")
            update_params.append(_normalize_title(title))
        if update_selected_model:
            normalized_model = (
                selected_model.strip() if selected_model and selected_model.strip() else None
            )
            set_clauses.append("selected_model = ?")
            update_params.append(normalized_model)
        if require_structured_ui is not None:
            set_clauses.append("require_structured_ui = ?")
            update_params.append(1 if require_structured_ui else 0)
        if attachments is not None:
            set_clauses.append("attachments_json = ?")
            update_params.append(_serialize_attachments(attachments))

        if turns is not None:
            last_model: str | None = None
            for turn in reversed(turns):
                if turn.telemetry is not None:
                    last_model = turn.telemetry.model
                    break
            set_clauses.append("last_model = ?")
            update_params.append(last_model)

        predicate, scope_params = scope.sql_predicate()
        statements: list[SqlStatement] = [
            (
                f"UPDATE workspace_sessions SET {', '.join(set_clauses)} "
                f"WHERE id = ? AND {predicate}",
                [*update_params, existing.id, *scope_params],
            )
        ]

        if turns is not None:
            statements.append(("DELETE FROM session_messages WHERE session_id = ?", [existing.id]))
            for seq, turn in enumerate(turns, start=1):
                turn_created = (turn.created_at or _utc_now()).isoformat()
                telemetry_json = (
                    turn.telemetry.model_dump_json() if turn.telemetry is not None else None
                )
                statements.append(
                    (
                        """
                        INSERT INTO session_messages (
                            id,
                            session_id,
                            seq,
                            role,
                            content,
                            component_ids_json,
                            error,
                            telemetry_json,
                            created_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        [
                            turn.id,
                            existing.id,
                            seq,
                            turn.role,
                            turn.content,
                            json.dumps(turn.component_ids, separators=(",", ":")),
                            turn.error,
                            telemetry_json,
                            turn_created,
                        ],
                    )
                )

        if components is not None:
            statements.append(
                ("DELETE FROM session_components WHERE session_id = ?", [existing.id])
            )
            for seq, component in enumerate(components, start=1):
                statements.append(
                    (
                        """
                        INSERT INTO session_components (
                            session_id,
                            id,
                            seq,
                            component_type,
                            component_json,
                            created_at,
                            updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        [
                            existing.id,
                            component.id,
                            seq,
                            component.type,
                            component.model_dump_json(),
                            now_iso,
                            now_iso,
                        ],
                    )
                )

        await self._execute_batch(statements)
        return await self.get_session(scope, existing.id)

    async def append_turn(
        self,
        scope: SessionScope,
        session_id: str,
        *,
        role: Literal["system", "user", "assistant", "tool"],
        content: str,
        turn_id: str | None = None,
        component_ids: Sequence[str] = (),
        components: Sequence[UIComponent] = (),
        error: str | None = None,
        telemetry: TelemetryPayload | None = None,
        auto_title_from_prompt: str | None = None,
        selected_model: str | None = None,
        update_selected_model: bool = False,
        require_structured_ui: bool | None = None,
    ) -> WorkspaceSessionDetail | None:
        """Append a conversation turn and upsert any emitted OpenUI components."""
        await self.initialize()
        validated_id = validate_session_id(session_id)
        predicate, scope_params = scope.sql_predicate()
        existing = await self._query_one(
            f"SELECT id, title FROM workspace_sessions WHERE id = ? AND {predicate}",
            [validated_id, *scope_params],
        )
        if existing is None:
            return None

        msg_seq_row = await self._query_one(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM session_messages WHERE session_id = ?",
            [validated_id],
        )
        next_msg_seq = int((msg_seq_row or {}).get("max_seq") or 0) + 1

        cmp_seq_row = await self._query_one(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM session_components WHERE session_id = ?",
            [validated_id],
        )
        next_cmp_seq = int((cmp_seq_row or {}).get("max_seq") or 0) + 1

        now_iso = _iso_now()
        resolved_turn_id = (
            turn_id.strip() if turn_id and turn_id.strip() else f"turn_{uuid.uuid4().hex[:16]}"
        )
        telemetry_json = telemetry.model_dump_json() if telemetry is not None else None
        statements: list[SqlStatement] = [
            (
                """
                INSERT INTO session_messages (
                    id,
                    session_id,
                    seq,
                    role,
                    content,
                    component_ids_json,
                    error,
                    telemetry_json,
                    created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    resolved_turn_id,
                    validated_id,
                    next_msg_seq,
                    role,
                    content,
                    json.dumps(list(component_ids), separators=(",", ":")),
                    error,
                    telemetry_json,
                    now_iso,
                ],
            )
        ]

        for offset, component in enumerate(components):
            statements.append(
                (
                    """
                    INSERT INTO session_components (
                        session_id,
                        id,
                        seq,
                        component_type,
                        component_json,
                        created_at,
                        updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(session_id, id) DO UPDATE SET
                        component_type = excluded.component_type,
                        component_json = excluded.component_json,
                        updated_at = excluded.updated_at
                    """,
                    [
                        validated_id,
                        component.id,
                        next_cmp_seq + offset,
                        component.type,
                        component.model_dump_json(),
                        now_iso,
                        now_iso,
                    ],
                )
            )

        set_clauses: list[str] = ["updated_at = ?"]
        update_params: list[SqlParam] = [now_iso]

        if (
            auto_title_from_prompt
            and str(existing.get("title") or "") == DEFAULT_SESSION_TITLE
        ):
            set_clauses.append("title = ?")
            update_params.append(derive_session_title(auto_title_from_prompt))

        if telemetry is not None:
            set_clauses.append("last_model = ?")
            update_params.append(telemetry.model)

        if update_selected_model:
            normalized_model = (
                selected_model.strip() if selected_model and selected_model.strip() else None
            )
            set_clauses.append("selected_model = ?")
            update_params.append(normalized_model)

        if require_structured_ui is not None:
            set_clauses.append("require_structured_ui = ?")
            update_params.append(1 if require_structured_ui else 0)

        statements.append(
            (
                f"UPDATE workspace_sessions SET {', '.join(set_clauses)} "
                f"WHERE id = ? AND {predicate}",
                [*update_params, validated_id, *scope_params],
            )
        )
        await self._execute_batch(statements)
        return await self.get_session(scope, validated_id)

    async def delete_session(self, scope: SessionScope, session_id: str) -> bool:
        """Delete a workspace session and its messages/components if in tenant scope."""
        await self.initialize()
        validated_id = validate_session_id(session_id)
        predicate, scope_params = scope.sql_predicate()
        existing = await self._query_one(
            f"SELECT id FROM workspace_sessions WHERE id = ? AND {predicate}",
            [validated_id, *scope_params],
        )
        if existing is None:
            return False

        await self._execute_batch(
            [
                ("DELETE FROM session_messages WHERE session_id = ?", [validated_id]),
                ("DELETE FROM session_components WHERE session_id = ?", [validated_id]),
                (
                    f"DELETE FROM workspace_sessions WHERE id = ? AND {predicate}",
                    [validated_id, *scope_params],
                ),
            ]
        )
        return True

    def _row_to_summary(self, row: Mapping[str, Any]) -> WorkspaceSessionSummary:
        attachments = _deserialize_attachments(row.get("attachments_json"))
        return WorkspaceSessionSummary(
            id=str(row["id"]),
            title=str(row["title"]),
            workspace_id=str(row["workspace_id"]),
            tenant_id=str(row["tenant_id"]),
            org_id=str(row["org_id"]) if row.get("org_id") is not None else None,
            user_id=str(row["user_id"]),
            selected_model=(
                str(row["selected_model"]) if row.get("selected_model") is not None else None
            ),
            require_structured_ui=bool(int(row.get("require_structured_ui") or 0)),
            message_count=int(row.get("message_count") or 0),
            component_count=int(row.get("component_count") or 0),
            attachment_count=len(attachments),
            last_model=str(row["last_model"]) if row.get("last_model") is not None else None,
            created_at=_parse_datetime(row.get("created_at")),
            updated_at=_parse_datetime(row.get("updated_at")),
        )


class SQLiteSessionStore(BaseSQLSessionStore):
    """Async SQLite session store backed by Python stdlib sqlite3."""

    backend_name = "sqlite"

    def __init__(self, db_path: str = ".data/canvasflow.db") -> None:
        super().__init__()
        self._db_path = db_path.strip() or ".data/canvasflow.db"
        self._conn: sqlite3.Connection | None = None
        self._op_lock = asyncio.Lock()

    def _get_connection(self) -> sqlite3.Connection:
        if self._conn is None:
            if self._db_path != ":memory:":
                Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
            conn = sqlite3.connect(self._db_path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            if self._db_path != ":memory:":
                conn.execute("PRAGMA journal_mode = WAL")
            self._conn = conn
        return self._conn

    def _sync_execute_schema(self, statements: Sequence[str]) -> None:
        conn = self._get_connection()
        with conn:
            for stmt in statements:
                conn.execute(stmt)

    def _sync_query_all(
        self, sql: str, params: Sequence[SqlParam]
    ) -> list[dict[str, Any]]:
        conn = self._get_connection()
        cursor = conn.execute(sql, tuple(params))
        rows = cursor.fetchall()
        return [dict(row) for row in rows]

    def _sync_execute_batch(self, statements: Sequence[SqlStatement]) -> None:
        conn = self._get_connection()
        with conn:
            for sql, params in statements:
                conn.execute(sql, tuple(params))

    def _sync_close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    async def _execute_schema(self, statements: Sequence[str]) -> None:
        async with self._op_lock:
            await asyncio.to_thread(self._sync_execute_schema, statements)

    async def _query_all(
        self, sql: str, params: Sequence[SqlParam] = ()
    ) -> list[dict[str, Any]]:
        async with self._op_lock:
            return await asyncio.to_thread(self._sync_query_all, sql, params)

    async def _execute_batch(self, statements: Sequence[SqlStatement]) -> None:
        async with self._op_lock:
            await asyncio.to_thread(self._sync_execute_batch, statements)

    async def aclose(self) -> None:
        async with self._op_lock:
            await asyncio.to_thread(self._sync_close)


class D1SessionStore(BaseSQLSessionStore):
    """Async Cloudflare D1 REST API session store."""

    backend_name = "d1"

    def __init__(
        self,
        *,
        account_id: str | None = None,
        database_id: str | None = None,
        api_token: str | None = None,
        base_url: str = "https://api.cloudflare.com/client/v4",
        timeout_seconds: float = 15.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        super().__init__()
        self._account_id = (account_id or "").strip()
        self._database_id = (database_id or "").strip()
        self._api_token = (api_token or "").strip()
        self._base_url = base_url.rstrip("/")
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(timeout=timeout_seconds)

    @property
    def is_configured(self) -> bool:
        """Return True when Cloudflare D1 account, database, and token are present."""
        return bool(self._account_id and self._database_id and self._api_token)

    def _endpoint(self) -> str:
        if not self.is_configured:
            raise SessionConfigError("Cloudflare D1 credentials are not configured")
        return (
            f"{self._base_url}/accounts/{self._account_id}"
            f"/d1/database/{self._database_id}/query"
        )

    async def _run_d1_query(
        self, sql: str, params: Sequence[SqlParam] = ()
    ) -> list[dict[str, Any]]:
        url = self._endpoint()
        headers = {
            "Authorization": f"Bearer {self._api_token}",
            "Content-Type": "application/json",
        }
        payload: dict[str, Any] = {"sql": sql}
        if params:
            payload["params"] = list(params)

        try:
            response = await self._client.post(url, headers=headers, json=payload)
        except httpx.HTTPError as exc:
            raise SessionUpstreamError(f"Cloudflare D1 transport error: {exc}") from exc

        if response.status_code >= 400:
            raise SessionUpstreamError(
                f"Cloudflare D1 query failed with HTTP {response.status_code}"
            )

        body = response.json()
        if not isinstance(body, dict) or not body.get("success", False):
            errors = body.get("errors") if isinstance(body, dict) else None
            raise SessionUpstreamError(f"Cloudflare D1 query rejected: {errors}")

        result_entries = body.get("result")
        if not isinstance(result_entries, list) or not result_entries:
            return []
        first_entry = result_entries[0]
        if not isinstance(first_entry, dict) or not first_entry.get("success", True):
            raise SessionUpstreamError("Cloudflare D1 query execution returned failure")
        rows = first_entry.get("results")
        if not isinstance(rows, list):
            return []
        return [dict(row) for row in rows if isinstance(row, dict)]

    async def _execute_schema(self, statements: Sequence[str]) -> None:
        for stmt in statements:
            await self._run_d1_query(stmt)

    async def _query_all(
        self, sql: str, params: Sequence[SqlParam] = ()
    ) -> list[dict[str, Any]]:
        return await self._run_d1_query(sql, params)

    async def _execute_batch(self, statements: Sequence[SqlStatement]) -> None:
        for sql, params in statements:
            await self._run_d1_query(sql, params)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()


def create_session_store(settings: Settings) -> BaseSQLSessionStore:
    """Instantiate the configured session persistence store (D1 or SQLite)."""
    backend = settings.session_db_backend.strip().lower()
    has_d1 = bool(
        settings.d1_account_id and settings.d1_database_id and settings.d1_api_token
    )
    if backend == "d1":
        if not has_d1:
            raise SessionConfigError(
                "SESSION_DB_BACKEND=d1 requires D1_ACCOUNT_ID, D1_DATABASE_ID, and D1_API_TOKEN"
            )
        return D1SessionStore(
            account_id=settings.d1_account_id,
            database_id=settings.d1_database_id,
            api_token=settings.d1_api_token,
            base_url=settings.d1_base_url,
        )
    if backend == "auto" and has_d1:
        return D1SessionStore(
            account_id=settings.d1_account_id,
            database_id=settings.d1_database_id,
            api_token=settings.d1_api_token,
            base_url=settings.d1_base_url,
        )
    return SQLiteSessionStore(db_path=settings.sqlite_db_path)
