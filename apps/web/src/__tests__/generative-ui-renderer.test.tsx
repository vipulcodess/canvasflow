import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CardComponent,
  ChartComponent,
  CodeBlockComponent,
  DiagramComponent,
  TableComponent,
} from "@canvasflow/schemas";
import { GenerativeUIRenderer } from "@/components/canvas/GenerativeUIRenderer";

const SAMPLE_CHART: ChartComponent = {
  id: "cmp_chart_test",
  type: "chart",
  title: "Monthly Token Usage",
  description: "Prompt vs completion",
  props: {
    chartType: "bar",
    xKey: "month",
    series: [
      { key: "prompt", label: "Prompt Tokens", color: "#6366f1" },
      { key: "completion", label: "Completion Tokens" },
    ],
    data: [
      { month: "Jan", prompt: 12000, completion: 4200 },
      { month: "Feb", prompt: 18500, completion: 6100 },
    ],
    xLabel: "Month",
    yLabel: "Tokens",
    showLegend: true,
    stacked: false,
  },
};

const SAMPLE_TABLE: TableComponent = {
  id: "cmp_table_test",
  type: "table",
  title: "Model Routing Matrix",
  props: {
    columns: [
      { key: "model", label: "Model", type: "text", sortable: true },
      { key: "latencyMs", label: "Latency", type: "number", sortable: true },
      { key: "tier", label: "Tier", type: "badge" },
      { key: "active", label: "Active", type: "boolean" },
    ],
    rows: [
      { model: "Claude Sonnet", latencyMs: 1450, tier: "reasoning", active: true },
      { model: "Gemini Flash", latencyMs: 320, tier: "router", active: false },
    ],
    caption: "Benchmarked via OpenRouter",
  },
};

const SAMPLE_CARD: CardComponent = {
  id: "cmp_card_test",
  type: "card",
  title: "Workspace Cost Summary",
  props: {
    subtitle: "Last 24 hours",
    body: "Routing saved 42% on LLM spend.",
    variant: "highlight",
    badge: "Optimized",
    metrics: [
      { label: "Total Spend", value: "$1.84", delta: "-18%", trend: "down" },
      { label: "Avg Latency", value: "640 ms", trend: "neutral" },
    ],
    tags: ["openrouter", "telemetry"],
    actions: [
      { label: "Inspect Traces", actionId: "open_telemetry" },
      { label: "Docs", href: "https://openrouter.ai/docs" },
    ],
  },
};

const SAMPLE_DIAGRAM: DiagramComponent = {
  id: "cmp_diagram_test",
  type: "diagram",
  title: "Streaming Pipeline",
  props: {
    format: "mermaid",
    direction: "LR",
    code: "flowchart LR\n  Web[Next.js] --> API[FastAPI]",
    caption: "Authenticated SSE",
  },
};

const SAMPLE_CODE: CodeBlockComponent = {
  id: "cmp_code_test",
  type: "code",
  title: "Health Route",
  props: {
    language: "python",
    filename: "app/main.py",
    code: "def health():\n    return {'status': 'ok'}",
    highlightLines: [2],
    showLineNumbers: true,
  },
};

describe("GenerativeUIRenderer", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders bar, line, area, pie, scatter, and empty chart states", () => {
    const { rerender } = render(<GenerativeUIRenderer component={SAMPLE_CHART} isLive />);
    expect(screen.getByRole("img", { name: "Monthly Token Usage" })).toBeInTheDocument();
    expect(screen.getByText("Prompt Tokens")).toBeInTheDocument();
    expect(screen.getByText("Completion Tokens")).toBeInTheDocument();
    expect(screen.getByText("Live")).toBeInTheDocument();

    for (const chartType of ["line", "area", "pie", "scatter"] as const) {
      rerender(
        <GenerativeUIRenderer
          component={{
            ...SAMPLE_CHART,
            props: { ...SAMPLE_CHART.props, chartType },
          }}
        />,
      );
      expect(screen.getByRole("img", { name: "Monthly Token Usage" })).toBeInTheDocument();
    }

    rerender(
      <GenerativeUIRenderer
        component={{
          ...SAMPLE_CHART,
          props: { ...SAMPLE_CHART.props, data: [] },
        }}
      />,
    );
    expect(screen.getByText("No chart data available.")).toBeInTheDocument();
  });

  it("toggles component JSON inspection in ComponentFrame", () => {
    render(<GenerativeUIRenderer component={SAMPLE_CHART} />);
    const toggleBtn = screen.getByRole("button", { name: /JSON/i });
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId("ui-component-json-cmp_chart_test")).toHaveTextContent(
      '"cmp_chart_test"',
    );
    fireEvent.click(screen.getByRole("button", { name: /UI/i }));
    expect(screen.getByRole("img", { name: "Monthly Token Usage" })).toBeInTheDocument();
  });

  it("renders table columns, formatted cells, caption, and supports sorting", () => {
    render(<GenerativeUIRenderer component={SAMPLE_TABLE} />);

    expect(screen.getByText("Benchmarked via OpenRouter")).toBeInTheDocument();
    expect(screen.getByText("reasoning")).toBeInTheDocument();
    expect(screen.getByText("True")).toBeInTheDocument();
    expect(screen.getByText("False")).toBeInTheDocument();

    const getRowModels = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.querySelector("td")?.textContent);

    expect(getRowModels()).toEqual(["Claude Sonnet", "Gemini Flash"]);

    fireEvent.click(screen.getByRole("button", { name: /Latency/i }));
    expect(getRowModels()).toEqual(["Gemini Flash", "Claude Sonnet"]);

    fireEvent.click(screen.getByRole("button", { name: /Latency/i }));
    expect(getRowModels()).toEqual(["Claude Sonnet", "Gemini Flash"]);
  });

  it("renders card metrics, tags, variant, and invokes action handler", () => {
    const onCardAction = vi.fn();
    render(<GenerativeUIRenderer component={SAMPLE_CARD} onCardAction={onCardAction} />);

    expect(screen.getByTestId("card-body-cmp_card_test")).toHaveAttribute(
      "data-variant",
      "highlight",
    );
    expect(screen.getByText("Optimized")).toBeInTheDocument();
    expect(screen.getByText("$1.84")).toBeInTheDocument();
    expect(screen.getByText("-18%")).toBeInTheDocument();
    expect(screen.getByText("#openrouter")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Docs/i })).toHaveAttribute(
      "href",
      "https://openrouter.ai/docs",
    );

    fireEvent.click(screen.getByRole("button", { name: "Inspect Traces" }));
    expect(onCardAction).toHaveBeenCalledWith(
      { label: "Inspect Traces", actionId: "open_telemetry" },
      SAMPLE_CARD,
    );
  });

  it("renders Mermaid SVG when renderer succeeds and falls back cleanly on error", async () => {
    const okRenderer = vi.fn().mockResolvedValue('<svg data-testid="mock-svg"><g /></svg>');
    render(
      <GenerativeUIRenderer component={SAMPLE_DIAGRAM} renderMermaid={okRenderer} />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("diagram-svg-cmp_diagram_test")).toBeInTheDocument();
    });
    expect(screen.getByText("Authenticated SSE")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Source/i }));
    expect(screen.getByTestId("diagram-source-cmp_diagram_test")).toHaveTextContent(
      "flowchart LR",
    );

    cleanup();
    const failRenderer = vi.fn().mockRejectedValue(new Error("getBBox unavailable"));
    render(
      <GenerativeUIRenderer component={SAMPLE_DIAGRAM} renderMermaid={failRenderer} />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("diagram-fallback-cmp_diagram_test")).toHaveTextContent(
        "flowchart LR",
      );
    });
  });

  it("renders code block with filename, language, and highlighted lines", () => {
    render(<GenerativeUIRenderer component={SAMPLE_CODE} />);
    expect(screen.getByText("app/main.py")).toBeInTheDocument();
    expect(screen.getByText("python")).toBeInTheDocument();
    expect(screen.getByText("def health():")).toBeInTheDocument();
  });
});
