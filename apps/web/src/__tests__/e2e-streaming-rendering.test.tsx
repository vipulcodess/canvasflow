import { readFileSync } from "node:fs";
import path from "node:path";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  safeParseUIComponent,
  type StreamEvent,
  type UIComponent,
} from "@canvasflow/schemas";
import { WorkspaceCanvasInner } from "@/components/canvas/WorkspaceCanvas";
import type { WorkspaceSessionDetail } from "@/lib/sessions-api";

interface OpenUIFixtureFile {
  validComponents: UIComponent[];
  validEvents: StreamEvent[];
}

function loadSharedFixtures(): OpenUIFixtureFile {
  const fixturePath = path.resolve(
    import.meta.dirname,
    "../../../../packages/schemas/tests/fixtures/openui_samples.json",
  );
  return JSON.parse(readFileSync(fixturePath, "utf8")) as OpenUIFixtureFile;
}

function makeChunkedSseStream(
  rawSse: string,
  chunkSize = 41,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(rawSse);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
      }
      controller.close();
    },
  });
}

function formatSseFrame(event: StreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

describe("Next.js E2E streaming, schema validation, and component rendering", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("streams raw SSE frames via fetch, validates schemas, renders all 5 components, inspects telemetry, edits table, and exports CSV", async () => {
    const sessions = new Map<string, WorkspaceSessionDetail>();
    const capturedStreamBodies: Array<Record<string, unknown>> = [];
    const capturedPatchBodies: Array<Record<string, unknown>> = [];
    let capturedUploadAuth: string | null = null;

    const e2eEvents: StreamEvent[] = [
      { type: "text_delta", delta: "Analyzing regional CSV metrics. " },
      {
        type: "component",
        component: {
          id: "cmp_web_e2e_chart",
          type: "chart",
          title: "Regional P95 Latency",
          description: "Streamed over SSE",
          props: {
            chartType: "bar",
            xKey: "region",
            series: [{ key: "p95Ms", label: "P95 Latency (ms)", color: "#6366f1" }],
            data: [
              { region: "us-east", p95Ms: 42 },
              { region: "eu-west", p95Ms: 68 },
            ],
            xLabel: "Region",
            yLabel: "ms",
            showLegend: true,
          },
        },
      },
      {
        type: "component",
        component: {
          id: "cmp_web_e2e_table",
          type: "table",
          title: "Region SLA Table",
          props: {
            columns: [
              { key: "region", label: "Region", type: "text", sortable: true },
              { key: "p95Ms", label: "P95", type: "number", sortable: true },
              { key: "tier", label: "Tier", type: "badge" },
              { key: "healthy", label: "Healthy", type: "boolean" },
            ],
            rows: [
              { region: "us-east", p95Ms: 42, tier: "primary", healthy: true },
              { region: "eu-west", p95Ms: 68, tier: "edge", healthy: true },
            ],
            editable: true,
            exportable: true,
          },
        },
      },
      {
        type: "component",
        component: {
          id: "cmp_web_e2e_card",
          type: "card",
          title: "SLA Health Verdict",
          props: {
            subtitle: "Last 24h",
            body: "All regions meet the <100ms P95 SLA.",
            variant: "success",
            badge: "Healthy",
            metrics: [{ label: "Global P95", value: "55 ms", delta: "-8%", trend: "down" }],
            tags: ["sla", "r2-context"],
            actions: [{ label: "Check Runbook", actionId: "open_runbook" }],
          },
        },
      },
      {
        type: "component",
        component: {
          id: "cmp_web_e2e_diagram",
          type: "diagram",
          title: "Routing Topology",
          props: {
            format: "mermaid",
            direction: "LR",
            code: "flowchart LR\n  Edge --> US[us-east]\n  Edge --> EU[eu-west]",
            caption: "Multi-region edge routing",
          },
        },
      },
      {
        type: "component",
        component: {
          id: "cmp_web_e2e_code",
          type: "code",
          title: "SLA Filter Query",
          props: {
            language: "sql",
            filename: "sla_filter.sql",
            code: "SELECT region, p95_ms\nFROM metrics\nWHERE p95_ms < 100;",
            highlightLines: [1, 3],
            showLineNumbers: true,
          },
        },
      },
      { type: "text_delta", delta: "Summary complete." },
      {
        type: "telemetry",
        telemetry: {
          model: "anthropic/claude-3.7-sonnet",
          routerModel: "google/gemini-2.0-flash-001",
          latencyMs: 642,
          promptTokens: 310,
          completionTokens: 190,
          totalTokens: 500,
          estimatedCostUsd: 0.00378,
        },
      },
      { type: "done", finishReason: "stop" },
    ];

    // Include an SSE keep-alive comment, a malformed event, and [DONE] sentinel
    // to prove the streaming parser skips invalid frames without dropping valid UI.
    const rawSsePayload = [
      ": keep-alive\n\n",
      formatSseFrame(e2eEvents[0]),
      formatSseFrame(e2eEvents[1]),
      'event: component\ndata: {"type":"component","component":{"id":"","type":"card","title":"Bad","props":{}}}\n\n',
      formatSseFrame(e2eEvents[2]),
      formatSseFrame(e2eEvents[3]),
      formatSseFrame(e2eEvents[4]),
      formatSseFrame(e2eEvents[5]),
      formatSseFrame(e2eEvents[6]),
      formatSseFrame(e2eEvents[7]),
      formatSseFrame(e2eEvents[8]),
      "data: [DONE]\n\n",
    ].join("");

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const authHeader = headers.get("Authorization");

      if (url.includes("/api/files/upload") && method === "POST") {
        capturedUploadAuth = authHeader;
        return new Response(
          JSON.stringify({
            fileId: "file_e2e_1",
            key: "workspaces/org_e2e_team/org_e2e_team/abc123def456-regions.csv",
            filename: "regions.csv",
            extension: ".csv",
            contentType: "text/csv",
            sizeBytes: 33,
            workspaceId: "org_e2e_team",
            downloadUrl:
              "https://acct.r2.cloudflarestorage.com/canvasflow/regions.csv?X-Amz-Signature=sig",
            expiresIn: 900,
            uploadedAt: "2026-12-15T10:00:00Z",
            preview: "region,p95_ms\nus-east,42\n",
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/api/sessions?") && method === "GET") {
        return new Response(
          JSON.stringify({
            tenantId: "org_e2e_team",
            orgId: "org_e2e_team",
            userId: "user_e2e_1",
            backend: "sqlite",
            sessions: Array.from(sessions.values()),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/api/sessions") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          title?: string | null;
          workspaceId?: string | null;
          selectedModel?: string | null;
          requireStructuredUi?: boolean;
          attachments?: WorkspaceSessionDetail["attachments"];
        };
        const created: WorkspaceSessionDetail = {
          id: "sess_e2e_1",
          title: body.title || "Untitled Session",
          workspaceId: body.workspaceId || "org_e2e_team",
          tenantId: "org_e2e_team",
          orgId: "org_e2e_team",
          userId: "user_e2e_1",
          selectedModel: body.selectedModel ?? null,
          requireStructuredUi: body.requireStructuredUi ?? true,
          messageCount: 0,
          componentCount: 0,
          attachmentCount: body.attachments?.length ?? 0,
          lastModel: null,
          createdAt: "2026-12-15T10:00:00Z",
          updatedAt: "2026-12-15T10:00:00Z",
          attachments: body.attachments ?? [],
          turns: [],
          components: [],
        };
        sessions.set(created.id, created);
        return new Response(JSON.stringify(created), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.endsWith("/api/sessions/sess_e2e_1") && method === "PATCH") {
        const patchPayload = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        capturedPatchBodies.push(patchPayload);
        const existing = sessions.get("sess_e2e_1");
        if (!existing) {
          return new Response(JSON.stringify({ detail: "Not found" }), { status: 404 });
        }
        const updated: WorkspaceSessionDetail = {
          ...existing,
          components:
            (patchPayload.components as UIComponent[] | undefined) ??
            existing.components,
          updatedAt: "2026-12-15T10:05:00Z",
        };
        sessions.set(updated.id, updated);
        return new Response(JSON.stringify(updated), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.endsWith("/api/chat/stream") && method === "POST") {
        expect(authHeader).toBe("Bearer jwt_e2e_token");
        capturedStreamBodies.push(
          JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        );
        return new Response(makeChunkedSseStream(rawSsePayload, 37), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      throw new Error(`Unexpected fetch call: ${method} ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);
    const createObjectUrlSpy = vi.fn(() => "blob:canvasflow-test-csv");
    const revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const getAuthToken = vi.fn(async () => "jwt_e2e_token");

    render(
      <WorkspaceCanvasInner
        clerkEnabled
        workspaceId="org_e2e_team"
        orgSlug="acme-ai"
        getAuthToken={getAuthToken}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("session-persistence-status")).toHaveTextContent("New");
    });

    // 1. Attach CSV context file through real files-api -> fetch
    const csvFile = new File(["region,p95_ms\nus-east,42\n"], "regions.csv", {
      type: "text/csv",
    });
    fireEvent.change(screen.getByLabelText("Attach context file"), {
      target: { files: [csvFile] },
    });

    await waitFor(() => {
      expect(screen.getByTestId("attachment-chip-regions.csv")).toBeInTheDocument();
    });
    expect(capturedUploadAuth).toBe("Bearer jwt_e2e_token");

    // 2. Submit prompt -> real createWorkspaceSession + streamChat over chunked SSE bytes
    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Analyze regional latency" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("canvas-component-count")).toHaveTextContent("5");
    });

    expect(capturedStreamBodies).toHaveLength(1);
    expect(capturedStreamBodies[0]).toMatchObject({
      sessionId: "sess_e2e_1",
      workspaceId: "org_e2e_team",
      requireStructuredUi: true,
      hasAttachments: true,
      attachmentKeys: [
        "workspaces/org_e2e_team/org_e2e_team/abc123def456-regions.csv",
      ],
    });

    // 3. Assert live streamed prose and all 5 OpenUI component types rendered in DOM
    expect(
      screen.getByText("Analyzing regional CSV metrics. Summary complete."),
    ).toBeInTheDocument();

    expect(screen.getByRole("img", { name: "Regional P95 Latency" })).toBeInTheDocument();
    expect(screen.getByText("P95 Latency (ms)")).toBeInTheDocument();

    expect(screen.getByTestId("table-element-cmp_web_e2e_table")).toBeInTheDocument();
    expect(screen.getByText("primary")).toBeInTheDocument();

    expect(screen.getByTestId("card-body-cmp_web_e2e_card")).toHaveAttribute(
      "data-variant",
      "success",
    );
    expect(screen.getByText("$0.00378", { exact: false })).toBeInTheDocument();
    expect(screen.getByText("55 ms")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check Runbook" }));
    expect(screen.getByText(/Triggered "Check Runbook"/)).toBeInTheDocument();

    expect(screen.getByTestId("ui-component-cmp_web_e2e_diagram")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Source/i }));
    expect(
      screen.getByTestId("diagram-source-cmp_web_e2e_diagram"),
    ).toHaveTextContent("Edge --> US[us-east]");

    expect(screen.getByText("sla_filter.sql")).toBeInTheDocument();
    expect(screen.getByText("sql")).toBeInTheDocument();
    expect(screen.getByText("WHERE p95_ms < 100;")).toBeInTheDocument();

    // 4. Inspect TelemetryDrawer populated from streamed telemetry event
    fireEvent.click(screen.getByTestId("canvas-last-telemetry"));
    expect(screen.getByTestId("telemetry-drawer")).toBeInTheDocument();
    expect(screen.getByTestId("telemetry-model-selected")).toHaveTextContent(
      "anthropic/claude-3.7-sonnet",
    );
    expect(screen.getByTestId("telemetry-latency")).toHaveTextContent("642 ms");
    expect(screen.getByTestId("telemetry-tokens")).toHaveTextContent("500 total");
    expect(screen.getByTestId("telemetry-cost")).toHaveTextContent("$0.00378");

    // 5. Interactive table edit triggers PATCH /api/sessions/sess_e2e_1 and CSV export works
    fireEvent.click(screen.getByText("42"));
    const editInput = screen.getByLabelText("Edit P95 row 1");
    fireEvent.change(editInput, { target: { value: "39" } });
    fireEvent.keyDown(editInput, { key: "Enter" });

    expect(screen.getByText("39")).toBeInTheDocument();
    expect(screen.getByTestId("table-edited-badge-cmp_web_e2e_table")).toBeInTheDocument();

    await waitFor(() => {
      expect(capturedPatchBodies.length).toBeGreaterThanOrEqual(1);
    });
    const lastPatch = capturedPatchBodies.at(-1);
    const patchedComponents = lastPatch?.components as UIComponent[];
    const patchedTable = patchedComponents.find((c) => c.id === "cmp_web_e2e_table");
    expect(patchedTable?.type).toBe("table");
    if (patchedTable?.type === "table") {
      expect(patchedTable.props.rows[0].p95Ms).toBe(39);
    }

    fireEvent.click(screen.getByTestId("export-csv-cmp_web_e2e_table"));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("export-csv-cmp_web_e2e_table")).toHaveTextContent(
      "Exported",
    );

    // 6. Filter pills cover all 5 streamed component types
    fireEvent.click(screen.getByRole("button", { name: /^code \(1\)$/i }));
    expect(screen.getByTestId("ui-component-cmp_web_e2e_code")).toBeInTheDocument();
    expect(screen.queryByTestId("ui-component-cmp_web_e2e_chart")).not.toBeInTheDocument();
  });

  it("renders every component from shared openui_samples.json fixtures streamed as raw SSE bytes", async () => {
    const fixtures = loadSharedFixtures();
    const sseFrames = [
      ...fixtures.validComponents.map((component) =>
        formatSseFrame({ type: "component", component }),
      ),
      ...fixtures.validEvents
        .filter((ev) => ev.type !== "error" && ev.type !== "done")
        .map((ev) => formatSseFrame(ev)),
      formatSseFrame({ type: "done", finishReason: "stop" }),
    ].join("");

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/api/sessions?") && method === "GET") {
        return new Response(
          JSON.stringify({
            tenantId: "org_fixture",
            orgId: "org_fixture",
            userId: "user_fixture",
            backend: "sqlite",
            sessions: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/api/sessions") && method === "POST") {
        return new Response(
          JSON.stringify({
            id: "sess_fixture_1",
            title: "Fixture Test",
            workspaceId: "org_fixture",
            tenantId: "org_fixture",
            orgId: "org_fixture",
            userId: "user_fixture",
            selectedModel: null,
            requireStructuredUi: true,
            messageCount: 0,
            componentCount: 0,
            attachmentCount: 0,
            lastModel: null,
            createdAt: "2026-12-15T10:00:00Z",
            updatedAt: "2026-12-15T10:00:00Z",
            attachments: [],
            turns: [],
            components: [],
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/api/chat/stream") && method === "POST") {
        return new Response(makeChunkedSseStream(sseFrames, 29), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      throw new Error(`Unexpected fetch call: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const getAuthToken = vi.fn(async () => "jwt_fixture");

    render(
      <WorkspaceCanvasInner
        clerkEnabled
        workspaceId="org_fixture"
        getAuthToken={getAuthToken}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("session-persistence-status")).toHaveTextContent("New");
    });

    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Render all schema fixtures" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("canvas-component-count")).toHaveTextContent("6");
    });

    for (const component of fixtures.validComponents) {
      expect(
        screen.getByTestId(`ui-component-${component.id}`),
      ).toBeInTheDocument();
      const validated = safeParseUIComponent(component);
      expect(validated.success).toBe(true);
    }
    expect(screen.getByTestId("ui-component-cmp_card_stream")).toBeInTheDocument();
    expect(screen.getByText("Monthly Token Usage")).toBeInTheDocument();
    expect(screen.getByText("Model Routing Matrix")).toBeInTheDocument();
    expect(screen.getByText("Workspace Cost Summary")).toBeInTheDocument();
    expect(screen.getByText("CanvasFlow Streaming Architecture")).toBeInTheDocument();
    expect(screen.getByText("FastAPI Health Endpoint")).toBeInTheDocument();
  });

  it("surfaces FastAPI HTTP errors and mid-stream SSE error events while keeping streamed UI", async () => {
    let streamCall = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/api/sessions?") && method === "GET") {
        return new Response(
          JSON.stringify({
            tenantId: "user_err",
            orgId: null,
            userId: "user_err",
            backend: "sqlite",
            sessions: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/api/sessions") && method === "POST") {
        return new Response(
          JSON.stringify({
            id: "sess_err_1",
            title: "Error Handling",
            workspaceId: "user_err",
            tenantId: "user_err",
            orgId: null,
            userId: "user_err",
            selectedModel: null,
            requireStructuredUi: true,
            messageCount: 0,
            componentCount: 0,
            attachmentCount: 0,
            lastModel: null,
            createdAt: "2026-12-15T10:00:00Z",
            updatedAt: "2026-12-15T10:00:00Z",
            attachments: [],
            turns: [],
            components: [],
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.endsWith("/api/chat/stream") && method === "POST") {
        streamCall += 1;
        if (streamCall === 1) {
          return new Response(
            JSON.stringify({ detail: "OpenRouter API key is not configured" }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          );
        }

        const partialStream = [
          formatSseFrame({ type: "text_delta", delta: "Partial output before error." }),
          formatSseFrame({
            type: "component",
            component: {
              id: "cmp_partial_card",
              type: "card",
              title: "Partial Card",
              props: { body: "Rendered before stream interruption", variant: "warning" },
            },
          }),
          formatSseFrame({
            type: "error",
            message: "Upstream rate limit exceeded",
            code: "429",
          }),
          formatSseFrame({ type: "done", finishReason: "error" }),
        ].join("");

        return new Response(makeChunkedSseStream(partialStream, 23), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      throw new Error(`Unexpected fetch call: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const getAuthToken = vi.fn(async () => "jwt_err");

    render(
      <WorkspaceCanvasInner
        clerkEnabled
        workspaceId="user_err"
        getAuthToken={getAuthToken}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("session-persistence-status")).toHaveTextContent("New");
    });

    // 1. HTTP 503 error detail surfaces in alert
    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "First attempt" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "OpenRouter API key is not configured",
      );
    });

    // 2. Mid-stream SSE error keeps partial card component and renders error banner
    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Second attempt" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("ui-component-cmp_partial_card")).toBeInTheDocument();
    });
    expect(screen.getByText("Partial output before error.")).toBeInTheDocument();
    expect(screen.getByText("Upstream rate limit exceeded")).toBeInTheDocument();
  });
});
