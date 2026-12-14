import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamEvent } from "@canvasflow/schemas";
import {
  WorkspaceCanvas,
  type FileUploadFn,
  type SessionTransport,
  type StreamTransportFn,
} from "@/components/canvas/WorkspaceCanvas";
import type { WorkspaceSessionDetail } from "@/lib/sessions-api";

const MOCK_EVENTS: StreamEvent[] = [
  { type: "text_delta", delta: "Generating live workspace components..." },
  {
    type: "component",
    component: {
      id: "cmp_live_chart",
      type: "chart",
      title: "Latency Trend",
      props: {
        chartType: "line",
        xKey: "step",
        series: [{ key: "ms", label: "Latency (ms)" }],
        data: [
          { step: "T1", ms: 420 },
          { step: "T2", ms: 310 },
        ],
      },
    },
  },
  {
    type: "component",
    component: {
      id: "cmp_live_table",
      type: "table",
      title: "Providers",
      props: {
        columns: [{ key: "provider", label: "Provider", type: "text" }],
        rows: [{ provider: "OpenRouter" }],
      },
    },
  },
  {
    type: "component",
    component: {
      id: "cmp_live_card",
      type: "card",
      title: "Routing Verdict",
      props: {
        body: "Selected reasoning tier.",
        variant: "success",
        actions: [{ label: "Re-run Check", actionId: "rerun_check" }],
      },
    },
  },
  {
    type: "component",
    component: {
      id: "cmp_live_diagram",
      type: "diagram",
      title: "Flow",
      props: {
        format: "mermaid",
        code: "flowchart LR\n  A --> B",
      },
    },
  },
  {
    type: "telemetry",
    telemetry: {
      model: "anthropic/claude-3.7-sonnet",
      routerModel: "google/gemini-2.0-flash-001",
      latencyMs: 512,
      promptTokens: 120,
      completionTokens: 80,
      totalTokens: 200,
      estimatedCostUsd: 0.0015,
    },
  },
  { type: "done", finishReason: "stop" },
];

describe("WorkspaceCanvas", () => {
  afterEach(() => {
    cleanup();
  });

  it("streams text deltas, renders Chart/Table/Card/Diagram live, and filters by type", async () => {
    const transport = vi.fn<StreamTransportFn>(async ({ onEvent }) => {
      for (const event of MOCK_EVENTS) {
        onEvent(event);
      }
    });

    render(<WorkspaceCanvas clerkEnabled={false} streamTransport={transport} />);

    const input = screen.getByLabelText("Prompt input");
    fireEvent.change(input, { target: { value: "Analyze latency and architecture" } });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("canvas-component-count")).toHaveTextContent("4");
    });

    expect(screen.getByText("Generating live workspace components...")).toBeInTheDocument();
    expect(screen.getByTestId("ui-component-cmp_live_chart")).toBeInTheDocument();
    expect(screen.getByTestId("ui-component-cmp_live_table")).toBeInTheDocument();
    expect(screen.getByTestId("ui-component-cmp_live_card")).toBeInTheDocument();
    expect(screen.getByTestId("ui-component-cmp_live_diagram")).toBeInTheDocument();
    expect(screen.getByTestId("canvas-last-telemetry")).toHaveTextContent(
      "anthropic/claude-3.7-sonnet · $0.0015",
    );

    // Filter to table only
    fireEvent.click(screen.getByRole("button", { name: /^table \(1\)$/i }));
    expect(screen.getByTestId("ui-component-cmp_live_table")).toBeInTheDocument();
    expect(screen.queryByTestId("ui-component-cmp_live_chart")).not.toBeInTheDocument();

    // Reset filter to all and verify card action notice
    fireEvent.click(screen.getByRole("button", { name: /^all \(4\)$/i }));
    fireEvent.click(screen.getByRole("button", { name: "Re-run Check" }));
    expect(screen.getByText(/Triggered "Re-run Check"/)).toBeInTheDocument();

    // Clear canvas
    fireEvent.click(screen.getByRole("button", { name: /Clear/i }));
    expect(screen.getByTestId("canvas-component-count")).toHaveTextContent("0");
    expect(screen.getByText("No OpenUI components streamed yet")).toBeInTheDocument();
  });

  it("displays stream error events in the conversation turn", async () => {
    const errorTransport = vi.fn<StreamTransportFn>(async ({ onEvent }) => {
      onEvent({ type: "text_delta", delta: "Partial prose..." });
      onEvent({ type: "error", message: "Upstream rate limit exceeded", code: "429" });
      onEvent({ type: "done", finishReason: "error" });
    });

    render(<WorkspaceCanvas clerkEnabled={false} streamTransport={errorTransport} />);

    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Trigger error" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Upstream rate limit exceeded");
    });
    expect(screen.getByText("Partial prose...")).toBeInTheDocument();
  });

  it("attaches validated CSV/JSON/Markdown context files and sends attachmentKeys when streaming", async () => {
    const uploadMock = vi.fn<FileUploadFn>(async ({ file }) => ({
      id: "file_123",
      key: "workspaces/org_1/ws_1/abc123def456-metrics.csv",
      filename: file.name,
      extension: ".csv",
      sizeBytes: file.size,
      downloadUrl: "https://acct.r2.cloudflarestorage.com/bucket/metrics.csv?X-Amz-Signature=sig",
    }));

    const transportMock = vi.fn<StreamTransportFn>(async ({ onEvent }) => {
      onEvent({ type: "text_delta", delta: "Analyzed attached CSV." });
      onEvent({ type: "done", finishReason: "stop" });
    });

    render(
      <WorkspaceCanvas
        clerkEnabled={false}
        workspaceId="ws_1"
        onUploadFile={uploadMock}
        streamTransport={transportMock}
      />,
    );

    const fileInput = screen.getByLabelText("Attach context file");

    // Reject unsupported extension
    const badFile = new File(["binary"], "photo.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Unsupported file type");

    // Attach valid CSV file
    const csvFile = new File(["region,rps\nus,420\n"], "metrics.csv", {
      type: "text/csv",
    });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => {
      expect(screen.getByTestId("attachment-chip-metrics.csv")).toBeInTheDocument();
    });
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(
      screen.getByLabelText("Open presigned URL for metrics.csv"),
    ).toHaveAttribute(
      "href",
      "https://acct.r2.cloudflarestorage.com/bucket/metrics.csv?X-Amz-Signature=sig",
    );

    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Chart the CSV regions" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(transportMock).toHaveBeenCalledTimes(1);
    });
    expect(transportMock.mock.calls[0][0].hasAttachments).toBe(true);
    expect(transportMock.mock.calls[0][0].attachmentKeys).toEqual([
      "workspaces/org_1/ws_1/abc123def456-metrics.csv",
    ]);
  });

  it("hydrates persisted sessions, creates a new session on prompt, and deletes sessions", async () => {
    const existingDetail: WorkspaceSessionDetail = {
      id: "sess_saved_1",
      title: "Saved Org Session",
      workspaceId: "org_1",
      tenantId: "org_1",
      orgId: "org_1",
      userId: "user_1",
      selectedModel: "anthropic/claude-3.7-sonnet",
      requireStructuredUi: true,
      messageCount: 2,
      componentCount: 1,
      attachmentCount: 0,
      lastModel: "anthropic/claude-3.7-sonnet",
      createdAt: "2026-12-12T09:00:00Z",
      updatedAt: "2026-12-12T09:05:00Z",
      attachments: [],
      turns: [
        {
          id: "t_1",
          role: "user",
          content: "Show saved status",
          componentIds: [],
          createdAt: "2026-12-12T09:00:00Z",
        },
        {
          id: "t_2",
          role: "assistant",
          content: "Restored from SQLite.",
          componentIds: ["cmp_saved_card"],
          telemetry: {
            model: "anthropic/claude-3.7-sonnet",
            routerModel: "google/gemini-2.0-flash-001",
            latencyMs: 320,
            promptTokens: 80,
            completionTokens: 40,
            totalTokens: 120,
            estimatedCostUsd: 0.0009,
          },
          createdAt: "2026-12-12T09:05:00Z",
        },
      ],
      components: [
        {
          id: "cmp_saved_card",
          type: "card",
          title: "Persisted Card",
          props: {
            body: "Loaded from D1/SQLite",
            variant: "success",
          },
        },
      ],
    };

    const createdDetail: WorkspaceSessionDetail = {
      id: "sess_new_2",
      title: "Build a fresh metric card",
      workspaceId: "org_1",
      tenantId: "org_1",
      orgId: "org_1",
      userId: "user_1",
      selectedModel: "anthropic/claude-3.7-sonnet",
      requireStructuredUi: true,
      messageCount: 0,
      componentCount: 0,
      attachmentCount: 0,
      lastModel: null,
      createdAt: "2026-12-12T10:00:00Z",
      updatedAt: "2026-12-12T10:00:00Z",
      attachments: [],
      turns: [],
      components: [],
    };

    const sessionTransport: SessionTransport = {
      listSessions: vi.fn(async () => [existingDetail]),
      getSession: vi.fn(async () => existingDetail),
      createSession: vi.fn(async () => createdDetail),
      updateSession: vi.fn(async () => existingDetail),
      deleteSession: vi.fn(async () => {}),
    };

    const streamTransport = vi.fn<StreamTransportFn>(async ({ onEvent }) => {
      onEvent({ type: "text_delta", delta: "Created fresh session!" });
      onEvent({ type: "done", finishReason: "stop" });
    });

    render(
      <WorkspaceCanvas
        clerkEnabled={false}
        workspaceId="org_1"
        sessionTransport={sessionTransport}
        streamTransport={streamTransport}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ui-component-cmp_saved_card")).toBeInTheDocument();
    });
    expect(screen.getByText("Restored from SQLite.")).toBeInTheDocument();
    expect(screen.getByTestId("session-persistence-status")).toHaveTextContent("Saved");

    // Start a fresh session and stream a prompt -> should create sess_new_2 and pass sessionId
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(screen.queryByTestId("ui-component-cmp_saved_card")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Build a fresh metric card" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));

    await waitFor(() => {
      expect(streamTransport).toHaveBeenCalledTimes(1);
    });
    expect(sessionTransport.createSession).toHaveBeenCalledTimes(1);
    expect(streamTransport.mock.calls[0][0].sessionId).toBe("sess_new_2");

    // Delete active session
    fireEvent.click(screen.getByRole("button", { name: "Delete session" }));
    await waitFor(() => {
      expect(sessionTransport.deleteSession).toHaveBeenCalledWith({
        sessionId: "sess_new_2",
      });
    });
  });

  it("opens per-message telemetry drawer for individual turns and switches between turns", async () => {
    let callCount = 0;
    const multiTurnTransport = vi.fn<StreamTransportFn>(async ({ onEvent }) => {
      callCount += 1;
      if (callCount === 1) {
        onEvent({ type: "text_delta", delta: "First fast response." });
        onEvent({
          type: "telemetry",
          telemetry: {
            model: "google/gemini-2.0-flash-001",
            routerModel: "google/gemini-2.0-flash-001",
            latencyMs: 245,
            promptTokens: 90,
            completionTokens: 45,
            totalTokens: 135,
            estimatedCostUsd: 0.000027,
          },
        });
      } else {
        onEvent({ type: "text_delta", delta: "Second reasoning response." });
        onEvent({
          type: "telemetry",
          telemetry: {
            model: "anthropic/claude-3.7-sonnet",
            routerModel: "google/gemini-2.0-flash-001",
            latencyMs: 1180,
            promptTokens: 400,
            completionTokens: 250,
            totalTokens: 650,
            estimatedCostUsd: 0.00495,
          },
        });
      }
      onEvent({ type: "done", finishReason: "stop" });
    });

    render(<WorkspaceCanvas clerkEnabled={false} streamTransport={multiTurnTransport} />);

    // First message
    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Summarize status" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));
    await waitFor(() => {
      expect(screen.getByText("First fast response.")).toBeInTheDocument();
    });

    // Second message
    fireEvent.change(screen.getByLabelText("Prompt input"), {
      target: { value: "Build detailed forecast" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Stream$/i }));
    await waitFor(() => {
      expect(screen.getByText("Second reasoning response.")).toBeInTheDocument();
    });

    // Click telemetry trigger on the FIRST assistant message (index 2 in turns list: user, assistant, user, assistant)
    const firstTurnTrigger = screen.getByRole("button", {
      name: "Inspect telemetry for message 2",
    });
    fireEvent.click(firstTurnTrigger);

    const drawer = screen.getByTestId("telemetry-drawer");
    expect(drawer).toBeInTheDocument();
    expect(screen.getByTestId("telemetry-model-selected")).toHaveTextContent(
      "google/gemini-2.0-flash-001",
    );
    expect(screen.getByTestId("telemetry-latency")).toHaveTextContent("245 ms");
    expect(screen.getByTestId("telemetry-tokens")).toHaveTextContent("135 total");
    expect(screen.getByTestId("telemetry-cost")).toHaveTextContent("$0.000027");

    // Step to next message telemetry inside drawer
    fireEvent.click(screen.getByRole("button", { name: "Next telemetry message" }));
    expect(screen.getByTestId("telemetry-model-selected")).toHaveTextContent(
      "anthropic/claude-3.7-sonnet",
    );
    expect(screen.getByTestId("telemetry-latency")).toHaveTextContent("1,180 ms");
    expect(screen.getByTestId("telemetry-tokens")).toHaveTextContent("650 total");
    expect(screen.getByTestId("telemetry-cost")).toHaveTextContent("$0.00495");

    // Close and re-open via canvas header badge
    fireEvent.click(screen.getByRole("button", { name: "Close telemetry drawer" }));
    expect(screen.queryByTestId("telemetry-drawer")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("canvas-last-telemetry"));
    expect(screen.getByTestId("telemetry-drawer")).toBeInTheDocument();
    expect(screen.getByTestId("telemetry-model-selected")).toHaveTextContent(
      "anthropic/claude-3.7-sonnet",
    );
  });

  it("persists interactive table edits to active session and supports CSV export", async () => {
    const savedTableSession: WorkspaceSessionDetail = {
      id: "sess_table_1",
      title: "Editable Table Session",
      workspaceId: "org_1",
      tenantId: "org_1",
      orgId: "org_1",
      userId: "user_1",
      selectedModel: null,
      requireStructuredUi: true,
      messageCount: 1,
      componentCount: 1,
      attachmentCount: 0,
      lastModel: "anthropic/claude-3.7-sonnet",
      createdAt: "2026-12-14T09:00:00Z",
      updatedAt: "2026-12-14T09:00:00Z",
      attachments: [],
      turns: [
        {
          id: "t_1",
          role: "assistant",
          content: "Here is your editable matrix.",
          componentIds: ["cmp_sess_table"],
        },
      ],
      components: [
        {
          id: "cmp_sess_table",
          type: "table",
          title: "Benchmark Table",
          props: {
            columns: [
              { key: "model", label: "Model", type: "text", sortable: true },
              { key: "latencyMs", label: "Latency", type: "number", sortable: true },
            ],
            rows: [
              { model: "Flash", latencyMs: 310 },
              { model: "Sonnet", latencyMs: 1200 },
            ],
            editable: true,
            exportable: true,
          },
        },
      ],
    };

    const sessionTransport: SessionTransport = {
      listSessions: vi.fn(async () => [savedTableSession]),
      getSession: vi.fn(async () => savedTableSession),
      createSession: vi.fn(async () => savedTableSession),
      updateSession: vi.fn(async ({ components }) => ({
        ...savedTableSession,
        components: components ?? savedTableSession.components,
      })),
      deleteSession: vi.fn(async () => {}),
    };

    render(
      <WorkspaceCanvas
        clerkEnabled={false}
        workspaceId="org_1"
        sessionTransport={sessionTransport}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("ui-component-cmp_sess_table")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("310"));
    const latencyInput = screen.getByLabelText("Edit Latency row 1");
    fireEvent.change(latencyInput, { target: { value: "290" } });
    fireEvent.keyDown(latencyInput, { key: "Enter" });

    expect(screen.getByText("290")).toBeInTheDocument();
    expect(screen.getByTestId("table-edited-badge-cmp_sess_table")).toBeInTheDocument();

    await waitFor(() => {
      expect(sessionTransport.updateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "sess_table_1",
          components: [
            expect.objectContaining({
              id: "cmp_sess_table",
              props: expect.objectContaining({
                rows: [
                  { model: "Flash", latencyMs: 290 },
                  { model: "Sonnet", latencyMs: 1200 },
                ],
              }),
            }),
          ],
        }),
      );
    });

    fireEvent.click(screen.getByTestId("export-csv-cmp_sess_table"));
    expect(screen.getByTestId("export-csv-cmp_sess_table")).toHaveTextContent(
      "Exported",
    );
  });
});
