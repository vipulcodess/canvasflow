import type { StreamEvent, UIComponent } from "@canvasflow/schemas";

export interface DemoPreset {
  id: string;
  label: string;
  prompt: string;
}

export const DEMO_PRESETS: readonly DemoPreset[] = [
  {
    id: "showcase",
    label: "Full UI Showcase",
    prompt: "Compare model routing latency, spend summary, and streaming architecture.",
  },
  {
    id: "chart",
    label: "Token Usage Chart",
    prompt: "Plot monthly prompt vs completion token throughput.",
  },
  {
    id: "table",
    label: "Routing Matrix Table",
    prompt: "Show a sortable model routing matrix with latency and tier badges.",
  },
  {
    id: "diagram",
    label: "Pipeline Diagram",
    prompt: "Draw a Mermaid diagram of the Clerk JWT + FastAPI SSE streaming pipeline.",
  },
] as const;

const DEMO_CARD: UIComponent = {
  id: "cmp_demo_card",
  type: "card",
  title: "Workspace Cost Summary",
  description: "Multi-model router optimization across recent turns",
  props: {
    subtitle: "Last 24 hours",
    body: "Routing routine prompts to Gemini Flash reduced token spend by 42% while reserving Claude Sonnet for structured OpenUI synthesis.",
    variant: "highlight",
    badge: "Optimized",
    metrics: [
      { label: "Total Spend", value: "$1.84", delta: "-18%", trend: "down" },
      { label: "Avg Latency", value: "640 ms", delta: "-110 ms", trend: "down" },
      { label: "UI Accuracy", value: "99.4%", delta: "+0.8%", trend: "up" },
    ],
    tags: ["openrouter", "multi-model", "openui"],
    actions: [{ label: "Inspect Pipeline", actionId: "inspect_pipeline" }],
  },
};

const DEMO_CHART: UIComponent = {
  id: "cmp_demo_chart",
  type: "chart",
  title: "Monthly Token Throughput",
  description: "Prompt vs. completion tokens streamed across workspace tiers",
  props: {
    chartType: "bar",
    xKey: "month",
    series: [
      { key: "prompt", label: "Prompt Tokens", color: "#6366f1" },
      { key: "completion", label: "Completion Tokens", color: "#10b981" },
    ],
    data: [
      { month: "Jan", prompt: 12400, completion: 4200 },
      { month: "Feb", prompt: 18500, completion: 6100 },
      { month: "Mar", prompt: 24200, completion: 8900 },
      { month: "Apr", prompt: 29800, completion: 11200 },
    ],
    xLabel: "Month",
    yLabel: "Tokens",
    showLegend: true,
    stacked: false,
  },
};

const DEMO_TABLE: UIComponent = {
  id: "cmp_demo_table",
  type: "table",
  title: "Model Routing Matrix",
  description: "Active tiers configured in apps/api ModelRouter",
  props: {
    columns: [
      { key: "model", label: "Model", type: "text", sortable: true },
      { key: "tier", label: "Tier", type: "badge", sortable: true },
      { key: "latencyMs", label: "Latency (ms)", type: "number", sortable: true },
      { key: "structuredUi", label: "OpenUI Ready", type: "boolean", sortable: true },
    ],
    rows: [
      {
        model: "google/gemini-2.0-flash-001",
        tier: "router",
        latencyMs: 310,
        structuredUi: true,
      },
      {
        model: "anthropic/claude-3.7-sonnet",
        tier: "reasoning",
        latencyMs: 1240,
        structuredUi: true,
      },
      {
        model: "deepseek/deepseek-r1",
        tier: "reasoning",
        latencyMs: 1680,
        structuredUi: true,
      },
    ],
    editable: true,
    exportable: true,
    caption: "Click headers to sort, cells to edit, or export to CSV",
  },
};

const DEMO_DIAGRAM: UIComponent = {
  id: "cmp_demo_diagram",
  type: "diagram",
  title: "CanvasFlow Streaming Architecture",
  description: "Authenticated SSE pipeline from Next.js to FastAPI & OpenRouter",
  props: {
    format: "mermaid",
    direction: "LR",
    code: [
      "flowchart LR",
      "  Web[Next.js Canvas] -->|Clerk JWT| API[FastAPI /api/chat/stream]",
      "  API -->|Route Tier| Router[Gemini Flash Router]",
      "  API -->|Stream SSE| Model[Claude / DeepSeek]",
      "  Model -->|OpenUI Blocks| Parser[OpenUIStreamParser]",
      "  Parser -->|Validated Events| Web",
    ].join("\n"),
    caption: "Live Mermaid diagram rendered from streamed DiagramComponent",
  },
};

function selectDemoComponents(prompt: string): UIComponent[] {
  const normalized = prompt.toLowerCase();
  const wantsChart = /chart|plot|token|trend|graph|bar|line/.test(normalized);
  const wantsTable = /table|matrix|row|column|benchmark/.test(normalized);
  const wantsDiagram = /diagram|mermaid|architecture|pipeline|flow/.test(normalized);
  const wantsCard = /card|summary|cost|kpi|metric/.test(normalized);

  if (wantsChart && !wantsTable && !wantsDiagram && !wantsCard) {
    return [DEMO_CHART, DEMO_CARD];
  }
  if (wantsTable && !wantsChart && !wantsDiagram && !wantsCard) {
    return [DEMO_TABLE];
  }
  if (wantsDiagram && !wantsChart && !wantsTable && !wantsCard) {
    return [DEMO_DIAGRAM];
  }
  return [DEMO_CARD, DEMO_CHART, DEMO_TABLE, DEMO_DIAGRAM];
}

export function buildDemoStreamEvents(prompt: string): StreamEvent[] {
  const components = selectDemoComponents(prompt);
  const events: StreamEvent[] = [
    { type: "text_delta", delta: "Streaming live Generative UI components for: " },
    { type: "text_delta", delta: `“${prompt.trim()}”\n\n` },
  ];

  for (const component of components) {
    events.push({
      type: "text_delta",
      delta: `• Rendered **${component.title}** (\`${component.type}\`)\n`,
    });
    events.push({
      type: "component",
      component,
    });
  }

  events.push({
    type: "text_delta",
    delta: "\nAll streamed schemas validated via `@canvasflow/schemas`.",
  });
  events.push({
    type: "telemetry",
    telemetry: {
      model: "anthropic/claude-3.7-sonnet",
      routerModel: "google/gemini-2.0-flash-001",
      latencyMs: 642,
      promptTokens: 318,
      completionTokens: 214,
      totalTokens: 532,
      estimatedCostUsd: 0.0024,
    },
  });
  events.push({ type: "done", finishReason: "stop" });
  return events;
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function streamDemoChat(options: {
  prompt: string;
  onEvent: (event: StreamEvent) => void;
  signal?: AbortSignal;
  stepDelayMs?: number;
}): Promise<void> {
  const { prompt, onEvent, signal, stepDelayMs = 110 } = options;
  const events = buildDemoStreamEvents(prompt);
  for (const event of events) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    await waitWithSignal(stepDelayMs, signal);
    onEvent(event);
  }
}
