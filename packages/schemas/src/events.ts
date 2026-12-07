/**
 * Streaming SSE event and telemetry schema definitions for CanvasFlow.
 * Mirrors `packages/schemas/python/canvasflow_schemas/events.py`.
 */

import type { UIComponent } from "./components.js";

export const STREAM_EVENT_TYPES = [
  "text_delta",
  "component",
  "telemetry",
  "error",
  "done",
] as const;

export type StreamEventType = (typeof STREAM_EVENT_TYPES)[number];

export interface TelemetryPayload {
  model: string;
  routerModel?: string | null;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface TextDeltaEvent {
  type: "text_delta";
  delta: string;
}

export interface ComponentStreamEvent {
  type: "component";
  component: UIComponent;
}

export interface TelemetryStreamEvent {
  type: "telemetry";
  telemetry: TelemetryPayload;
}

export interface ErrorStreamEvent {
  type: "error";
  message: string;
  code?: string | null;
}

export interface DoneStreamEvent {
  type: "done";
  finishReason?: string | null;
}

export type StreamEvent =
  | TextDeltaEvent
  | ComponentStreamEvent
  | TelemetryStreamEvent
  | ErrorStreamEvent
  | DoneStreamEvent;
