-- Workspace session persistence schema compatible with SQLite and Cloudflare D1.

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
);

CREATE INDEX IF NOT EXISTS idx_workspace_sessions_org_updated
    ON workspace_sessions (org_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_workspace_sessions_user_updated
    ON workspace_sessions (user_id, updated_at DESC);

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
);

CREATE INDEX IF NOT EXISTS idx_session_messages_session_seq
    ON session_messages (session_id, seq ASC);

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
);

CREATE INDEX IF NOT EXISTS idx_session_components_session_seq
    ON session_components (session_id, seq ASC);
