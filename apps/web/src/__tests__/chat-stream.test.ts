import { describe, expect, it, vi } from "vitest";
import type { StreamEvent } from "@canvasflow/schemas";
import {
  ChatStreamError,
  parseSseBuffer,
  streamChat,
} from "@/lib/chat-stream";
import { buildDemoStreamEvents, streamDemoChat } from "@/lib/demo-stream";

function makeReadableStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("parseSseBuffer", () => {
  it("parses incremental frames across chunk boundaries", () => {
    const frame1 =
      'event: text_delta\ndata: {"type":"text_delta","delta":"Hello "}\n\n';
    const frame2 =
      'event: component\ndata: {"type":"component","component":{"id":"cmp_1","type":"card","title":"Summary","props":{"body":"Ready","variant":"success"}}}\n\n';

    const combined = frame1 + frame2;
    const splitAt = Math.floor(combined.length / 2);

    const first = parseSseBuffer(combined.slice(0, splitAt), false);
    expect(first.errors).toEqual([]);
    expect(first.events).toHaveLength(1);
    expect(first.events[0]).toEqual({ type: "text_delta", delta: "Hello " });

    const second = parseSseBuffer(first.remainder + combined.slice(splitAt), true);
    expect(second.errors).toEqual([]);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].type).toBe("component");
  });

  it("ignores comments and [DONE] sentinel while reporting invalid payloads", () => {
    const raw = [
      ": keep-alive\r\n\r\n",
      "data: [DONE]\r\n\r\n",
      "data: {not-json}\r\n\r\n",
      'data: {"type":"unknown_event"}\r\n\r\n',
      'data: {"type":"done","finishReason":"stop"}',
    ].join("");

    const parsed = parseSseBuffer(raw, true);
    expect(parsed.remainder).toBe("");
    expect(parsed.events).toEqual([{ type: "done", finishReason: "stop" }]);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0]).toMatch(/Invalid SSE JSON/);
    expect(parsed.errors[1]).toMatch(/Invalid StreamEvent/);
  });
});

describe("streamChat", () => {
  it("posts authenticated request and streams validated events", async () => {
    const ssePayload = [
      'event: text_delta\ndata: {"type":"text_delta","delta":"Analyzing..."}\n\n',
      'event: component\ndata: {"type":"component","component":{"id":"cmp_tbl","type":"table","title":"Models","props":{"columns":[{"key":"name","label":"Name","type":"text"}],"rows":[{"name":"Sonnet"}]}}}\n\n',
      'event: telemetry\ndata: {"type":"telemetry","telemetry":{"model":"anthropic/claude-3.7-sonnet","routerModel":"google/gemini-2.0-flash-001","latencyMs":420,"promptTokens":100,"completionTokens":50,"totalTokens":150,"estimatedCostUsd":0.0012}}\n\n',
      'event: done\ndata: {"type":"done","finishReason":"stop"}\n\n',
    ];

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(makeReadableStream([ssePayload[0] + ssePayload[1].slice(0, 25), ssePayload[1].slice(25) + ssePayload[2] + ssePayload[3]]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const received: StreamEvent[] = [];
    await streamChat({
      apiUrl: "http://localhost:8000/",
      token: "jwt-token-123",
      fetchImpl: fetchMock,
      request: {
        messages: [{ role: "user", content: "Compare models" }],
        requireStructuredUi: true,
        workspaceId: "org_123",
      },
      onEvent: (event) => received.push(event),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/api/chat/stream");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer jwt-token-123",
      "Content-Type": "application/json",
    });

    expect(received.map((e) => e.type)).toEqual([
      "text_delta",
      "component",
      "telemetry",
      "done",
    ]);
  });

  it("throws ChatStreamError with FastAPI detail on HTTP errors", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ detail: "OpenRouter API key is not configured" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(
      streamChat({
        apiUrl: "http://localhost:8000",
        fetchImpl: fetchMock,
        request: { messages: [{ role: "user", content: "Hello" }] },
        onEvent: () => {},
      }),
    ).rejects.toMatchObject({
      name: "ChatStreamError",
      status: 503,
      message: "OpenRouter API key is not configured",
    } satisfies Partial<ChatStreamError>);
  });
});

describe("demo-stream", () => {
  it("builds showcase events for chart, table, card, and diagram", () => {
    const events = buildDemoStreamEvents("Compare routing, cost, chart, and diagram");
    const componentTypes = events
      .filter((e): e is Extract<StreamEvent, { type: "component" }> => e.type === "component")
      .map((e) => e.component.type);

    expect(componentTypes).toEqual(["card", "chart", "table", "diagram"]);
    expect(events.at(-1)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("streams demo events asynchronously when stepDelayMs is 0", async () => {
    const events: StreamEvent[] = [];
    await streamDemoChat({
      prompt: "Plot token chart",
      stepDelayMs: 0,
      onEvent: (e) => events.push(e),
    });

    expect(events.some((e) => e.type === "component" && e.component.type === "chart")).toBe(
      true,
    );
    expect(events.at(-1)?.type).toBe("done");
  });
});
