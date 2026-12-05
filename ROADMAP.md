# CanvasFlow Roadmap (Weeks 1–2)

## Week 1: Monorepo, Auth, Streaming & Generative UI
- [x] **Day 3:** Initialize `pnpm` + Turborepo monorepo (`apps/web`, `apps/api`, `packages/schemas`) with root lint/typecheck/test scripts.
- [ ] **Day 4:** Scaffold `apps/web` (Next.js App Router + Tailwind) with Clerk Auth + Organization switcher UI.
- [ ] **Day 5:** Scaffold `apps/api` (FastAPI) with `/health`, CORS, Clerk JWT verification middleware, and pytest setup.
- [ ] **Day 6:** Define shared OpenUI component schemas (Chart, Table, Card, Diagram, CodeBlock) in `packages/schemas` (TypeScript + Pydantic).
- [ ] **Day 7:** Implement OpenRouter client in `apps/api` with multi-model routing (fast router model vs. reasoning/UI model) and cost/token tracking.
- [ ] **Day 8:** Build SSE streaming endpoint (`/api/chat/stream`) emitting structured UI component events + text deltas.
- [ ] **Day 9:** Build frontend Generative UI renderer in `apps/web` that renders streamed Chart, Table, Card, and Diagram components live.

## Week 2: Context, Persistence, Telemetry & Deploy
- [ ] **Day 10:** Add Cloudflare R2 file upload endpoint + presigned URLs for attaching CSV/JSON/Markdown context to a workspace.
- [ ] **Day 11:** Add workspace session persistence (D1/SQLite) scoped by Clerk `org_id` / `user_id`.
- [ ] **Day 12:** Build per-message telemetry drawer showing model selected, latency (ms), token count, and estimated USD cost.
- [ ] **Day 13:** Add interactive table editing & CSV export on streamed UI components.
- [ ] **Day 14:** Write end-to-end integration tests for FastAPI streaming + schema validation and Next.js component rendering.
- [ ] **Day 15:** Configure Cloudflare deployment (`wrangler.jsonc` / Pages) and verify production build.
- [ ] **Day 16:** Polish `README.md` with architecture diagram (Mermaid), setup guide, env template, and screenshots.
