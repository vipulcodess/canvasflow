# CanvasFlow — Generative UI AI Workspace

CanvasFlow is a multi-tenant AI research and engineering copilot that streams **live, interactive UI components**—charts, editable tables, metric cards, Mermaid diagrams, and annotated code blocks—validated by shared OpenUI schemas instead of static markdown walls.

## Key Capabilities

- **Live Generative UI Streaming:** `POST /api/chat/stream` emits typed Server-Sent Events (`text_delta`, `component`, `telemetry`, `error`, `done`) validated against shared TypeScript and Pydantic v2 OpenUI schemas (`chart`, `table`, `card`, `diagram`, `code`).
- **Multi-Model Routing & Per-Message Telemetry:** `ModelRouter` in `apps/api` pairs a fast intent router (`google/gemini-2.0-flash-001`) with fast/reasoning synthesis models (`openai/gpt-4o-mini`, `anthropic/claude-3.7-sonnet`) via OpenRouter and surfaces model, latency, throughput (`tok/s`), token breakdown, and estimated USD cost in `TelemetryDrawer`.
- **Interactive Table Editing & CSV Export:** Streamed tables support typed inline cell editing, adding/deleting rows, resetting to streamed values, session persistence, and RFC 4180 CSV export.
- **Multi-Tenant Auth & Organizations:** Clerk Auth + Organizations (`org_id` / `user_id`) isolate workspace sessions, R2 context files, and API requests end-to-end via `ClerkAuthMiddleware` (RS256 JWKS / PEM verification).
- **Cloudflare-Native Context & Persistence:** Attach CSV/JSON/Markdown files to Cloudflare R2 (`/api/files`), persist multi-turn workspace sessions and edited components in Cloudflare D1 or local SQLite (`/api/sessions`), and deploy `apps/web` to Cloudflare Workers via `@opennextjs/cloudflare`.

---

## Architecture

### System Overview

```mermaid
flowchart LR
  subgraph Client["Browser · apps/web (Next.js 16 + Tailwind v4)"]
    UI["WorkspaceCanvas &amp; GenerativeUIRenderer"]
    Renderers["Chart · Table (CSV) · Card · Diagram (Mermaid) · Code"]
    Drawer["TelemetryDrawer (Latency · Tokens · USD)"]
    ClerkUI["Clerk Auth + OrganizationSwitcher"]
    UI --> Renderers
    UI --> Drawer
    ClerkUI --> UI
  end

  subgraph EdgeWeb["Cloudflare Workers · @opennextjs/cloudflare"]
    WebWorker["canvasflow-web (apps/web/wrangler.jsonc)"]
  end

  subgraph API["Backend · apps/api (FastAPI + Python 3.12)"]
    Middleware["ClerkAuthMiddleware (RS256 JWKS / PEM)"]
    Chat["POST /api/chat/stream (SSE + OpenUIStreamParser)"]
    Router["ModelRouter (Router / Fast / Reasoning)"]
    Files["/api/files (R2 SigV4 Client)"]
    Sessions["/api/sessions (CRUD + Turn Sync)"]
    Middleware --> Chat
    Middleware --> Files
    Middleware --> Sessions
    Chat --> Router
  end

  subgraph Schemas["Shared Contract · packages/schemas"]
    TS["TypeScript (@canvasflow/schemas)"]
    Py["Pydantic v2 (canvasflow_schemas)"]
  end

  subgraph Services["External &amp; Cloudflare Storage"]
    Clerk["Clerk (Auth &amp; Orgs)"]
    OpenRouter["OpenRouter API"]
    R2["Cloudflare R2 (canvasflow-context)"]
    D1["Cloudflare D1 / Local SQLite"]
  end

  Client <-->|"HTTPS / SSR"| WebWorker
  Client <-->|"Bearer JWT + SSE / REST"| Middleware
  Client -.->|"Validates frames"| TS
  API -.->|"Validates OpenUI blocks"| Py
  Middleware -->|"JWKS verify"| Clerk
  Router -->|"Streaming completions"| OpenRouter
  Files <-->|"Presigned &amp; direct object I/O"| R2
  Chat -->|"Hydrate attachments"| R2
  Sessions <-->|"org_id / user_id scoped"| D1
  Chat -->|"Persist turns &amp; telemetry"| D1
```

### SSE Streaming & Generative UI Pipeline

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant Web as WorkspaceCanvas (apps/web)
  participant API as FastAPI (/api/chat/stream)
  participant R2 as Cloudflare R2
  participant OR as OpenRouter (Router + UI Model)
  participant DB as D1 / SQLite Store

  User->>Web: Submit prompt + optional attached R2 keys
  Web->>API: POST /api/chat/stream (Authorization: Bearer Clerk JWT)
  API->>API: ClerkAuthMiddleware verifies org_id / user_id
  opt Attachment keys included
    API->>R2: Fetch &amp; truncate CSV/JSON/MD context
  end
  API->>OR: Route prompt via ModelRouter (fast router → UI model)
  loop Token stream
    OR-->>API: Chunked text + fenced OpenUI JSON blocks
    API->>API: OpenUIStreamParser validates UIComponent via Pydantic v2
    API-->>Web: SSE event: text_delta / component
    Web->>Web: Parse via @canvasflow/schemas &amp; render live
  end
  OR-->>API: Final usage &amp; latency stats
  API->>DB: Persist assistant turn, components, and telemetry
  API-->>Web: SSE event: telemetry + done
  Web->>User: Inspect metrics in TelemetryDrawer or edit Table &amp; export CSV
```

---

## Screenshots

### 1. Landing Page & Organization Entry
Multi-tenant entry point (`apps/web/src/app/page.tsx`) with Clerk sign-in, organization switcher, and workspace preview mode.

![CanvasFlow Landing Overview](docs/screenshots/landing-overview.png)

### 2. Live Workspace Canvas & Interactive Generative UI
Active workspace (`apps/web/src/app/workspace/page.tsx`) showing R2 context attachments, streamed `CardRenderer`, SVG `ChartRenderer`, and inline-editable `TableRenderer` with RFC 4180 CSV export.

![CanvasFlow Workspace Generative UI](docs/screenshots/workspace-generative-ui.png)

### 3. Mermaid Diagram, Schema Event & Message Telemetry Drawer
Rendered `DiagramRenderer` (Mermaid), `CodeBlockRenderer`, and the slide-over `TelemetryDrawer` displaying model routing, latency tier, throughput, token split, and cumulative session USD spend.

![CanvasFlow Telemetry Drawer and Diagram](docs/screenshots/telemetry-and-diagram.png)

---

## Monorepo Layout

```text
canvasflow/
├── apps/
│   ├── web/                    # Next.js 16 App Router, Tailwind CSS v4, Clerk UI, OpenNext Cloudflare config
│   │   ├── src/components/
│   │   │   ├── auth/           # ClerkProviderShell, OrgSwitcherBar
│   │   │   ├── canvas/         # WorkspaceCanvas, GenerativeUIRenderer, Chart/Table/Card/Diagram/Code, TelemetryDrawer
│   │   │   └── layout/         # AppHeader
│   │   ├── src/lib/            # chat-stream, files-api, sessions-api, table-csv, demo-stream, clerk-config
│   │   ├── wrangler.jsonc      # Cloudflare Workers deployment config (canvasflow-web)
│   │   └── .env.example        # Frontend env template
│   └── api/                    # FastAPI + Python 3.12 backend
│       ├── app/
│       │   ├── ai/             # OpenRouterClient, ModelRouter, pricing/token tracking
│       │   ├── auth/           # ClerkJWTVerifier (RS256 JWKS + PEM)
│       │   ├── chat/           # POST /api/chat/stream, OpenUIStreamParser, attachment prompt builder
│       │   ├── db/             # BaseSQLSessionStore, SQLiteSessionStore, D1SessionStore
│       │   ├── middleware/     # Pure-ASGI ClerkAuthMiddleware
│       │   ├── sessions/       # /api/sessions CRUD + inline table edit persistence
│       │   └── storage/        # Async SigV4 Cloudflare R2 client + /api/files routes
│       ├── migrations/         # 001_workspace_sessions.sql (D1 / SQLite schema)
│       ├── wrangler.jsonc      # Cloudflare D1 + R2 resource bindings
│       ├── Dockerfile          # Production container image for FastAPI
│       └── .env.example        # Backend env template
├── packages/
│   └── schemas/                # Shared OpenUI schemas (TypeScript + Pydantic v2) + cross-language JSON fixtures
├── docs/
│   └── screenshots/            # UI preview screenshots referenced in this README
├── .env.example                # Unified root environment template
├── package.json                # Root Turborepo scripts (lint, typecheck, test, build, dev)
├── pnpm-workspace.yaml
└── turbo.json
```

---

## Setup Guide (Local Development)

### Prerequisites

- **Node.js** `>= 20` and **pnpm** `9.15.0` (`corepack enable`)
- **Python** `>= 3.11` (3.12 recommended)
- **Clerk** application (optional for Local Preview Mode; required for authenticated workspace & org switching)
- **OpenRouter** API key (optional for UI demo mode; required for live model routing & streaming)

### 1. Install Dependencies

```bash
# Install JavaScript workspace packages and build shared schemas
pnpm install
pnpm --filter @canvasflow/schemas build

# Create Python virtualenv for apps/api and install dev + shared schema packages
cd apps/api
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -e ".[dev]" -e "../../packages/schemas/python"
cd ../..
```

### 2. Configure Environment Files

Copy the example templates for both apps (see the [Environment Template](#environment-template) section below for all variables):

```bash
cp apps/web/.env.example apps/web/.env.local
cp apps/api/.env.example apps/api/.env
```

> **Local Preview Mode (Zero Keys Required):** If `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` / `CLERK_SECRET_KEY` are left as placeholders, `apps/web` boots `/workspace` in **Local Preview Mode**, allowing you to run all built-in Generative UI demo presets (`Full UI Showcase`, `Token Usage Chart`, `Routing Matrix Table`, `Pipeline Diagram`), edit tables, export CSVs, and inspect the `TelemetryDrawer` immediately.

### 3. Run Locally

Start both Next.js (`http://localhost:3000`) and FastAPI (`http://localhost:8000`) with Turborepo:

```bash
pnpm dev
```

Or run each service individually in separate terminals:

```bash
# Terminal 1: FastAPI backend (http://localhost:8000)
pnpm --filter @canvasflow/api dev

# Terminal 2: Next.js frontend (http://localhost:3000)
pnpm --filter @canvasflow/web dev
```

### 4. Verify Lint, Typecheck & Tests

```bash
pnpm lint       # ruff + tsc + eslint across all workspaces
pnpm typecheck  # mypy --strict + tsc --noEmit across all workspaces
pnpm test       # Node schema tests + pytest + Vitest suites
pnpm build      # Build @canvasflow/schemas and @canvasflow/web
```

---

## Environment Template

A unified template is provided at [`.env.example`](.env.example), alongside app-specific templates at [`apps/web/.env.example`](apps/web/.env.example), [`apps/web/.dev.vars.example`](apps/web/.dev.vars.example), and [`apps/api/.env.example`](apps/api/.env.example).

```dotenv
# --- Frontend (apps/web/.env.local) ---
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_your_publishable_key
CLERK_SECRET_KEY=sk_test_your_secret_key
NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up
NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL=/workspace
NEXT_PUBLIC_CLERK_AFTER_SIGN_UP_URL=/workspace
NEXT_PUBLIC_API_URL=http://localhost:8000

# --- Backend (apps/api/.env) ---
APP_NAME=canvasflow-api
ENVIRONMENT=development
CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000

# Clerk JWT Verification
CLERK_JWKS_URL=https://your-clerk-domain.clerk.accounts.dev/.well-known/jwks.json
CLERK_JWT_KEY=
CLERK_ISSUER=https://your-clerk-domain.clerk.accounts.dev
CLERK_AUTHORIZED_PARTIES=http://localhost:3000

# OpenRouter Multi-Model Routing
OPENROUTER_API_KEY=
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_APP_URL=http://localhost:3000
OPENROUTER_APP_TITLE=CanvasFlow
OPENROUTER_TIMEOUT_SECONDS=60.0
OPENROUTER_MAX_RETRIES=1
OPENROUTER_ROUTER_MODEL=google/gemini-2.0-flash-001
OPENROUTER_FAST_MODEL=openai/gpt-4o-mini
OPENROUTER_REASONING_MODEL=anthropic/claude-3.7-sonnet
OPENROUTER_ENABLE_LLM_ROUTING=true

# Cloudflare R2 Object Storage (optional locally; required for /api/files)
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET_NAME=canvasflow-context
R2_ENDPOINT_URL=
R2_REGION=auto
R2_PRESIGN_TTL_SECONDS=900
R2_MAX_UPLOAD_BYTES=5242880

# Session Persistence (SQLite locally or Cloudflare D1 in production)
SESSION_DB_BACKEND=auto
SQLITE_DB_PATH=.data/canvasflow.db
D1_ACCOUNT_ID=
D1_DATABASE_ID=
D1_API_TOKEN=
D1_BASE_URL=https://api.cloudflare.com/client/v4
```

<details>
<summary>Environment Variable Reference Table</summary>

| Variable | App | Purpose |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | `web` | Clerk frontend/server keys; enables auth & org switcher |
| `NEXT_PUBLIC_API_URL` | `web` | Base URL for FastAPI backend requests |
| `CLERK_JWKS_URL` / `CLERK_JWT_KEY` | `api` | RS256 JWKS endpoint or PEM key for Clerk JWT verification |
| `CLERK_ISSUER`, `CLERK_AUTHORIZED_PARTIES` | `api` | Strict `iss` and `azp` claim validation |
| `OPENROUTER_API_KEY` | `api` | OpenRouter key for live LLM routing and streaming |
| `OPENROUTER_ROUTER_MODEL` | `api` | Lightweight model used to classify intent (`router`) |
| `OPENROUTER_FAST_MODEL`, `OPENROUTER_REASONING_MODEL` | `api` | Target models for fast chat vs. complex Generative UI |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | `api` | SigV4 credentials for workspace CSV/JSON/MD file storage |
| `SESSION_DB_BACKEND`, `SQLITE_DB_PATH` | `api` | `auto` (prefers D1 if configured, else SQLite), `sqlite`, or `d1` |
| `D1_ACCOUNT_ID`, `D1_DATABASE_ID`, `D1_API_TOKEN` | `api` | Cloudflare D1 REST API credentials for production persistence |

</details>

---

## API Endpoints (`apps/api`)

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Service health, name, and version |
| `GET` | `/api/auth/me` | Clerk JWT | Active `user_id`, `session_id`, `org_id`, `org_role`, `org_slug` |
| `POST` | `/api/chat/stream` | Clerk JWT | Streams `StreamEvent` SSE frames (`text_delta`, `component`, `telemetry`, `error`, `done`) |
| `POST` | `/api/files/presign` | Clerk JWT | Generates tenant-scoped R2 presigned PUT URLs |
| `POST` | `/api/files/upload` | Clerk JWT | Direct multipart upload (CSV/JSON/MD) to R2 |
| `GET` | `/api/files` | Clerk JWT | Lists workspace attachments scoped by `org_id` / `user_id` |
| `POST` | `/api/files/presign-download` | Clerk JWT | Generates presigned GET URL for an attachment |
| `DELETE` | `/api/files` | Clerk JWT | Deletes a tenant-owned attachment from R2 |
| `GET` | `/api/sessions` | Clerk JWT | Lists saved workspace sessions for the active tenant |
| `POST` | `/api/sessions` | Clerk JWT | Creates a new persisted workspace session |
| `GET` | `/api/sessions/{session_id}` | Clerk JWT | Hydrates full session turns, components, and telemetry |
| `PATCH` | `/api/sessions/{session_id}` | Clerk JWT | Updates session metadata or edited table component state |
| `DELETE` | `/api/sessions/{session_id}` | Clerk JWT | Deletes a workspace session |

---

## Cloudflare Production Deployment

### 1. Provision Cloudflare D1 & R2 (`apps/api`)

```bash
# Create D1 database and apply SQL schema migration
npx wrangler d1 create canvasflow-sessions --config apps/api/wrangler.jsonc
npx wrangler d1 migrations apply canvasflow-sessions --remote --config apps/api/wrangler.jsonc

# Create R2 bucket for workspace context attachments
npx wrangler r2 bucket create canvasflow-context
```

Update `database_id` in [`apps/api/wrangler.jsonc`](apps/api/wrangler.jsonc) and deploy the FastAPI backend container using [`apps/api/Dockerfile`](apps/api/Dockerfile) (for example on Fly.io, Cloud Run, Railway, or Cloudflare Containers) with your `CLERK_*`, `OPENROUTER_*`, `R2_*`, and `D1_*` environment variables.

### 2. Deploy Next.js Frontend (`apps/web`)

[`apps/web`](apps/web) uses `@opennextjs/cloudflare` configured via [`apps/web/wrangler.jsonc`](apps/web/wrangler.jsonc):

```bash
# Local Cloudflare Workers (workerd) preview
cp apps/web/.dev.vars.example apps/web/.dev.vars
pnpm --filter @canvasflow/web preview

# Build & deploy to Cloudflare Workers
pnpm --filter @canvasflow/web build:cloudflare
pnpm --filter @canvasflow/web deploy
```

Set `CLERK_SECRET_KEY` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` via `wrangler secret put` (and update `NEXT_PUBLIC_API_URL` in `apps/web/wrangler.jsonc` to your deployed FastAPI origin).
