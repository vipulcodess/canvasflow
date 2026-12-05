# CanvasFlow — Generative UI AI Workspace

An AI research & engineering copilot that streams **interactive UI components** (charts, editable tables, comparison cards, architecture diagrams) using an OpenUI-style structured schema instead of plain markdown walls.

## Stack
- **Monorepo:** `pnpm` workspaces + Turborepo (`apps/web`, `apps/api`, `packages/schemas`)
- **Frontend:** Next.js (App Router), TypeScript, Tailwind CSS
- **Backend:** FastAPI, Python 3, SSE streaming
- **AI Routing:** OpenRouter (multi-model routing + per-step cost/latency telemetry)
- **Auth & Orgs:** Clerk (Auth + Organizations)
- **Storage & Hosting:** Cloudflare R2 + Cloudflare Workers/Pages

## Status
- Phase 0 scaffolded. Daily implementation begins in Phase 1.
