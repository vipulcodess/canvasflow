import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamEvent } from "@canvasflow/schemas";
import {
  WorkspaceCanvas,
  type StreamTransportFn,
} from "@/components/canvas/WorkspaceCanvas";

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
});
