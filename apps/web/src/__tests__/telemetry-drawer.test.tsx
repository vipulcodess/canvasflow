import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TelemetryDrawer,
  formatLatencyMs,
  formatUsdCost,
  type TelemetryTurnEntry,
} from "@/components/canvas/TelemetryDrawer";

const ENTRY_ONE: TelemetryTurnEntry = {
  turnIndex: 1,
  turn: {
    id: "turn_1",
    role: "assistant",
    content: "Generated cost summary card and token chart.",
    componentIds: ["cmp_card_1", "cmp_chart_1"],
    createdAt: "2026-12-13T10:00:00Z",
    telemetry: {
      model: "anthropic/claude-3.7-sonnet",
      routerModel: "google/gemini-2.0-flash-001",
      latencyMs: 642,
      promptTokens: 320,
      completionTokens: 180,
      totalTokens: 500,
      estimatedCostUsd: 0.00366,
    },
  },
};

const ENTRY_TWO: TelemetryTurnEntry = {
  turnIndex: 2,
  turn: {
    id: "turn_2",
    role: "assistant",
    content: "Direct model override response with low token footprint.",
    componentIds: [],
    telemetry: {
      model: "google/gemini-2.0-flash-001",
      routerModel: null,
      latencyMs: 280,
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      estimatedCostUsd: 0.00003,
    },
  },
};

describe("TelemetryDrawer", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("formats latency and USD cost helpers accurately", () => {
    expect(formatLatencyMs(642.4)).toBe("642 ms");
    expect(formatLatencyMs(0)).toBe("0 ms");
    expect(formatUsdCost(0)).toBe("$0.0000");
    expect(formatUsdCost(0.0015)).toBe("$0.0015");
    expect(formatUsdCost(0.000042)).toBe("$0.000042");
    expect(formatUsdCost(1.25)).toBe("$1.2500");
  });

  it("renders nothing when closed or missing telemetry", () => {
    const { rerender } = render(
      <TelemetryDrawer
        isOpen={false}
        activeEntry={ENTRY_ONE}
        allEntries={[ENTRY_ONE]}
        onClose={() => {}}
        onSelectTurn={() => {}}
      />,
    );
    expect(screen.queryByTestId("telemetry-drawer")).not.toBeInTheDocument();

    rerender(
      <TelemetryDrawer
        isOpen
        activeEntry={{
          turnIndex: 1,
          turn: { ...ENTRY_ONE.turn, telemetry: null },
        }}
        allEntries={[]}
        onClose={() => {}}
        onSelectTurn={() => {}}
      />,
    );
    expect(screen.queryByTestId("telemetry-drawer")).not.toBeInTheDocument();
  });

  it("displays model selected, latency (ms), token counts, USD cost, and session totals", () => {
    render(
      <TelemetryDrawer
        isOpen
        activeEntry={ENTRY_ONE}
        allEntries={[ENTRY_ONE, ENTRY_TWO]}
        onClose={() => {}}
        onSelectTurn={() => {}}
      />,
    );

    expect(screen.getByTestId("telemetry-drawer")).toBeInTheDocument();
    expect(screen.getByText("Turn #1")).toBeInTheDocument();

    const modelCard = screen.getByTestId("telemetry-model-selected");
    expect(modelCard).toHaveTextContent("anthropic/claude-3.7-sonnet");
    expect(modelCard).toHaveTextContent("google/gemini-2.0-flash-001");
    expect(modelCard).toHaveTextContent("Multi-Model Routed");

    const latencyCard = screen.getByTestId("telemetry-latency");
    expect(latencyCard).toHaveTextContent("642 ms");
    expect(latencyCard).toHaveTextContent("Fast");
    expect(latencyCard).toHaveTextContent("280.4 tok/s");

    const costCard = screen.getByTestId("telemetry-cost");
    expect(costCard).toHaveTextContent("$0.00366");

    const tokensCard = screen.getByTestId("telemetry-tokens");
    expect(tokensCard).toHaveTextContent("500 total");
    expect(tokensCard).toHaveTextContent("320");
    expect(tokensCard).toHaveTextContent("180");
    expect(tokensCard).toHaveTextContent("64%");
    expect(tokensCard).toHaveTextContent("36%");

    expect(screen.getByText("#cmp_card_1")).toBeInTheDocument();
    expect(screen.getByText("#cmp_chart_1")).toBeInTheDocument();

    const totals = screen.getByTestId("telemetry-session-totals");
    expect(totals).toHaveTextContent("2 messages");
    expect(totals).toHaveTextContent("650");
    expect(totals).toHaveTextContent("461 ms");
    expect(totals).toHaveTextContent("$0.00369");
  });

  it("supports prev/next message navigation, direct-model label, clipboard copy, and closing", async () => {
    const onClose = vi.fn();
    const onSelectTurn = vi.fn();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = render(
      <TelemetryDrawer
        isOpen
        activeEntry={ENTRY_ONE}
        allEntries={[ENTRY_ONE, ENTRY_TWO]}
        onClose={onClose}
        onSelectTurn={onSelectTurn}
      />,
    );

    const prevBtn = screen.getByRole("button", { name: "Previous telemetry message" });
    const nextBtn = screen.getByRole("button", { name: "Next telemetry message" });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    fireEvent.click(nextBtn);
    expect(onSelectTurn).toHaveBeenCalledWith("turn_2");

    rerender(
      <TelemetryDrawer
        isOpen
        activeEntry={ENTRY_TWO}
        allEntries={[ENTRY_ONE, ENTRY_TWO]}
        onClose={onClose}
        onSelectTurn={onSelectTurn}
      />,
    );

    expect(screen.getByTestId("telemetry-model-selected")).toHaveTextContent("Direct Model");
    expect(screen.getByTestId("telemetry-model-selected")).toHaveTextContent(
      "Direct (manual override)",
    );
    expect(screen.getByTestId("telemetry-cost")).toHaveTextContent("$0.000030");

    fireEvent.click(screen.getByRole("button", { name: /Copy JSON/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole("button", { name: /Copied JSON/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("telemetry-drawer-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Close telemetry drawer" }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
