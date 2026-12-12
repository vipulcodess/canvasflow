import {
  safeParseStreamEvent,
  type StreamEvent,
} from "@canvasflow/schemas";

export type ChatMessageRole = "system" | "user" | "assistant" | "tool";

export interface ChatRequestMessage {
  role: ChatMessageRole;
  content: string;
}

export interface ChatStreamRequest {
  messages: ChatRequestMessage[];
  model?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  requireStructuredUi?: boolean;
  hasAttachments?: boolean;
  attachmentKeys?: string[];
  workspaceId?: string | null;
  sessionId?: string | null;
}

export class ChatStreamError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, options?: { status?: number; code?: string }) {
    super(message);
    this.name = "ChatStreamError";
    this.status = options?.status;
    this.code = options?.code;
  }
}

export interface ParsedSseChunk {
  events: StreamEvent[];
  errors: string[];
  remainder: string;
}

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  const base = configured && configured.length > 0 ? configured : "http://localhost:8000";
  return base.replace(/\/+$/, "");
}

function parseSseFrame(rawFrame: string): { event?: StreamEvent; error?: string } {
  const lines = rawFrame.split(/\r?\n/);
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) {
      continue;
    }
    if (line.startsWith("data:")) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) {
    return {};
  }

  const jsonPayload = dataLines.join("\n").trim();
  if (!jsonPayload || jsonPayload === "[DONE]") {
    return {};
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(jsonPayload);
  } catch (err) {
    return {
      error: `Invalid SSE JSON payload: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const parsed = safeParseStreamEvent(decoded);
  if (!parsed.success) {
    return {
      error: `Invalid StreamEvent (${parsed.error.path}): ${parsed.error.message}`,
    };
  }

  return { event: parsed.data };
}

/**
 * Incrementally extract complete SSE frames from a text buffer and validate
 * each frame against `@canvasflow/schemas`' `safeParseStreamEvent`.
 */
export function parseSseBuffer(buffer: string, flush = false): ParsedSseChunk {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const events: StreamEvent[] = [];
  const errors: string[] = [];

  let cursor = 0;
  while (cursor < normalized.length) {
    const boundary = normalized.indexOf("\n\n", cursor);
    if (boundary === -1) {
      break;
    }
    const rawFrame = normalized.slice(cursor, boundary);
    cursor = boundary + 2;

    if (rawFrame.trim().length === 0) {
      continue;
    }

    const result = parseSseFrame(rawFrame);
    if (result.event) {
      events.push(result.event);
    } else if (result.error) {
      errors.push(result.error);
    }
  }

  let remainder = normalized.slice(cursor);
  if (flush && remainder.trim().length > 0) {
    const result = parseSseFrame(remainder);
    if (result.event) {
      events.push(result.event);
    } else if (result.error) {
      errors.push(result.error);
    }
    remainder = "";
  }

  return { events, errors, remainder };
}

export interface StreamChatOptions {
  request: ChatStreamRequest;
  token?: string | null;
  apiUrl?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onEvent: (event: StreamEvent) => void;
  onParseWarning?: (message: string) => void;
}

async function extractErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) {
      return `Request failed with status ${response.status}`;
    }
    const parsed = JSON.parse(text) as { detail?: unknown; message?: unknown };
    if (typeof parsed.detail === "string" && parsed.detail.length > 0) {
      return parsed.detail;
    }
    if (typeof parsed.message === "string" && parsed.message.length > 0) {
      return parsed.message;
    }
    return text;
  } catch {
    return `Request failed with status ${response.status}`;
  }
}

export async function streamChat({
  request,
  token,
  apiUrl = getApiBaseUrl(),
  signal,
  fetchImpl = fetch,
  onEvent,
  onParseWarning,
}: StreamChatOptions): Promise<void> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const response = await fetchImpl(`${normalizedBaseUrl}/api/chat/stream`, {
    method: "POST",
    headers,
    body: JSON.stringify(request),
    signal,
  });

  if (!response.ok) {
    const detail = await extractErrorDetail(response);
    throw new ChatStreamError(detail, { status: response.status });
  }

  if (!response.body) {
    throw new ChatStreamError("Streaming response body is missing");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(buffer, false);
      buffer = parsed.remainder;

      for (const err of parsed.errors) {
        onParseWarning?.(err);
      }
      for (const event of parsed.events) {
        onEvent(event);
      }
    }

    buffer += decoder.decode();
    const flushed = parseSseBuffer(buffer, true);
    for (const err of flushed.errors) {
      onParseWarning?.(err);
    }
    for (const event of flushed.events) {
      onEvent(event);
    }
  } finally {
    reader.releaseLock();
  }
}
