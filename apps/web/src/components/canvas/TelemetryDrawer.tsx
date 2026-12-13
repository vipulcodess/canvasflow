"use client";

import type { TelemetryPayload } from "@canvasflow/schemas";
import {
  Activity,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  DollarSign,
  Hash,
  Layers,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";

export interface TelemetryTurnRecord {
  id: string;
  role: "user" | "assistant";
  content: string;
  componentIds: string[];
  error?: string | null;
  telemetry?: TelemetryPayload | null;
  createdAt?: string | null;
}

export interface TelemetryTurnEntry {
  turn: TelemetryTurnRecord;
  turnIndex: number;
}

export interface TelemetryDrawerProps {
  isOpen: boolean;
  activeEntry: TelemetryTurnEntry | null;
  allEntries: TelemetryTurnEntry[];
  onClose: () => void;
  onSelectTurn: (turnId: string) => void;
}

export function formatLatencyMs(latencyMs: number): string {
  if (!Number.isFinite(latencyMs) || latencyMs <= 0) {
    return "0 ms";
  }
  const rounded = Math.round(latencyMs);
  return `${rounded.toLocaleString("en-US")} ms`;
}

export function formatUsdCost(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) {
    return "$0.0000";
  }
  if (costUsd < 0.0001) {
    return `$${costUsd.toFixed(6)}`;
  }
  if (costUsd < 0.01) {
    const fixed6 = costUsd.toFixed(6);
    const trimmed = fixed6.replace(/0+$/, "");
    const decimals = trimmed.split(".")[1]?.length ?? 0;
    return decimals >= 4 ? `$${trimmed}` : `$${costUsd.toFixed(4)}`;
  }
  return `$${costUsd.toFixed(4)}`;
}

export function getLatencyTier(latencyMs: number): {
  label: string;
  badgeClass: string;
} {
  if (latencyMs < 800) {
    return {
      label: "Fast",
      badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    };
  }
  if (latencyMs < 2500) {
    return {
      label: "Moderate",
      badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    };
  }
  return {
    label: "Deep Reasoning",
    badgeClass: "border-purple-500/30 bg-purple-500/10 text-purple-300",
  };
}

export function computeTokensPerSecond(
  completionTokens: number,
  latencyMs: number,
): string | null {
  if (
    !Number.isFinite(completionTokens) ||
    !Number.isFinite(latencyMs) ||
    completionTokens <= 0 ||
    latencyMs <= 0
  ) {
    return null;
  }
  const tokPerSec = (completionTokens / latencyMs) * 1000;
  return `${tokPerSec.toFixed(1)} tok/s`;
}

function summarizeTurnContent(content: string, maxLength = 140): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return "Structured OpenUI response";
  }
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength - 3).trimEnd()}...`;
}

export function TelemetryDrawer({
  isOpen,
  activeEntry,
  allEntries,
  onClose,
  onSelectTurn,
}: TelemetryDrawerProps) {
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  const maybeTelemetry = activeEntry?.turn.telemetry ?? null;
  if (!isOpen || !activeEntry || !maybeTelemetry) {
    return null;
  }

  const telemetry: TelemetryPayload = maybeTelemetry;
  const { turn, turnIndex } = activeEntry;
  const currentEntryPos = allEntries.findIndex((entry) => entry.turn.id === turn.id);
  const prevEntry = currentEntryPos > 0 ? allEntries[currentEntryPos - 1] : null;
  const nextEntry =
    currentEntryPos >= 0 && currentEntryPos < allEntries.length - 1
      ? allEntries[currentEntryPos + 1]
      : null;

  const latencyTier = getLatencyTier(telemetry.latencyMs);
  const throughput = computeTokensPerSecond(
    telemetry.completionTokens,
    telemetry.latencyMs,
  );

  const safeTotalTokens = Math.max(
    telemetry.totalTokens,
    telemetry.promptTokens + telemetry.completionTokens,
  );
  const promptPct =
    safeTotalTokens > 0
      ? Math.round((telemetry.promptTokens / safeTotalTokens) * 100)
      : 0;
  const completionPct = safeTotalTokens > 0 ? 100 - promptPct : 0;

  const costPerThousandTokens =
    safeTotalTokens > 0
      ? (telemetry.estimatedCostUsd / safeTotalTokens) * 1000
      : null;

  const isRoutedViaFastModel =
    Boolean(telemetry.routerModel) && telemetry.routerModel !== telemetry.model;

  const sessionTotals = allEntries.reduce(
    (acc, entry) => {
      const item = entry.turn.telemetry;
      if (!item) return acc;
      acc.count += 1;
      acc.totalTokens += item.totalTokens;
      acc.totalCostUsd += item.estimatedCostUsd;
      acc.totalLatencyMs += item.latencyMs;
      return acc;
    },
    { count: 0, totalTokens: 0, totalCostUsd: 0, totalLatencyMs: 0 },
  );
  const avgSessionLatencyMs =
    sessionTotals.count > 0
      ? sessionTotals.totalLatencyMs / sessionTotals.count
      : 0;

  const isCopied = copiedTurnId === turn.id;

  async function handleCopyTelemetry() {
    const payload = {
      turnId: turn.id,
      turnIndex,
      model: telemetry.model,
      routerModel: telemetry.routerModel ?? null,
      latencyMs: telemetry.latencyMs,
      promptTokens: telemetry.promptTokens,
      completionTokens: telemetry.completionTokens,
      totalTokens: telemetry.totalTokens,
      estimatedCostUsd: telemetry.estimatedCostUsd,
      componentIds: turn.componentIds,
    };
    try {
      await navigator.clipboard?.writeText(JSON.stringify(payload, null, 2));
      setCopiedTurnId(turn.id);
    } catch {
      // Clipboard API may be restricted in non-HTTPS or headless environments.
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        data-testid="telemetry-drawer-backdrop"
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-zinc-950/70 backdrop-blur-xs transition-opacity"
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Message Telemetry"
        data-testid="telemetry-drawer"
        className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl"
      >
        <header className="flex items-center justify-between gap-3 border-b border-zinc-800 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-300">
              <Activity className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">
                  Message Telemetry
                </h2>
                <span className="rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300">
                  Turn #{turnIndex}
                </span>
              </div>
              <p className="truncate text-[11px] text-zinc-400">
                Per-message routing, latency, tokens, and USD cost
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {allEntries.length > 1 ? (
              <>
                <button
                  type="button"
                  aria-label="Previous telemetry message"
                  disabled={!prevEntry}
                  onClick={() => prevEntry && onSelectTurn(prevEntry.turn.id)}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Next telemetry message"
                  disabled={!nextEntry}
                  onClick={() => nextEntry && onSelectTurn(nextEntry.turn.id)}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </>
            ) : null}
            <button
              type="button"
              aria-label="Close telemetry drawer"
              onClick={onClose}
              className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition hover:border-zinc-700 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Message Preview */}
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-3.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
              <span className="font-medium text-zinc-300">Assistant Turn</span>
              <span className="font-mono text-[10px] text-zinc-500">
                {turn.id}
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
              {summarizeTurnContent(turn.content)}
            </p>
            {turn.createdAt ? (
              <p className="mt-2 font-mono text-[10px] text-zinc-500">
                Recorded: {turn.createdAt}
              </p>
            ) : null}
          </div>

          {/* Primary 4 Metrics Grid */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div
              data-testid="telemetry-model-selected"
              className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5 sm:col-span-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <Cpu className="h-3.5 w-3.5 text-indigo-400" />
                  Model Selected
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    isRoutedViaFastModel
                      ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-300"
                      : "border-zinc-700 bg-zinc-800 text-zinc-300"
                  }`}
                >
                  {isRoutedViaFastModel ? "Multi-Model Routed" : "Direct Model"}
                </span>
              </div>
              <p className="mt-2 break-all font-mono text-xs font-semibold text-zinc-100">
                {telemetry.model}
              </p>
              <p className="mt-1 font-mono text-[11px] text-zinc-400">
                Router:{" "}
                {telemetry.routerModel
                  ? telemetry.routerModel
                  : "Direct (manual override)"}
              </p>
            </div>

            <div
              data-testid="telemetry-latency"
              className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <Clock className="h-3.5 w-3.5 text-sky-400" />
                  Latency
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${latencyTier.badgeClass}`}
                >
                  {latencyTier.label}
                </span>
              </div>
              <p className="mt-2 font-mono text-lg font-semibold text-zinc-50">
                {formatLatencyMs(telemetry.latencyMs)}
              </p>
              <p className="mt-1 font-mono text-[11px] text-zinc-400">
                {throughput ? throughput : "Throughput n/a"}
              </p>
            </div>

            <div
              data-testid="telemetry-cost"
              className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
                  Estimated Cost
                </span>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  USD
                </span>
              </div>
              <p className="mt-2 font-mono text-lg font-semibold text-zinc-50">
                {formatUsdCost(telemetry.estimatedCostUsd)}
              </p>
              <p className="mt-1 font-mono text-[11px] text-zinc-400">
                {costPerThousandTokens !== null
                  ? `${formatUsdCost(costPerThousandTokens)} / 1K tok`
                  : "0 tokens"}
              </p>
            </div>

            <div
              data-testid="telemetry-tokens"
              className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5 sm:col-span-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                  <Hash className="h-3.5 w-3.5 text-amber-400" />
                  Token Count
                </span>
                <span className="font-mono text-xs font-semibold text-zinc-100">
                  {telemetry.totalTokens.toLocaleString("en-US")} total
                </span>
              </div>

              <div
                aria-label="Prompt vs completion token distribution"
                className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-zinc-800"
              >
                <div
                  style={{ width: `${promptPct}%` }}
                  className="bg-indigo-500 transition-all"
                />
                <div
                  style={{ width: `${completionPct}%` }}
                  className="bg-emerald-500 transition-all"
                />
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-indigo-500" />
                      Prompt
                    </span>
                    <span className="font-mono">{promptPct}%</span>
                  </div>
                  <p className="mt-1 font-mono text-sm font-semibold text-zinc-100">
                    {telemetry.promptTokens.toLocaleString("en-US")}
                  </p>
                </div>

                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-emerald-500" />
                      Completion
                    </span>
                    <span className="font-mono">{completionPct}%</span>
                  </div>
                  <p className="mt-1 font-mono text-sm font-semibold text-zinc-100">
                    {telemetry.completionTokens.toLocaleString("en-US")}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Linked OpenUI Components */}
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-indigo-400" />
                Generated OpenUI Components
              </span>
              <span className="font-mono text-zinc-300">
                {turn.componentIds.length}
              </span>
            </div>
            {turn.componentIds.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {turn.componentIds.map((cmpId) => (
                  <span
                    key={cmpId}
                    className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-indigo-300"
                  >
                    #{cmpId}
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-1.5 text-xs text-zinc-500">
                No structured OpenUI components emitted on this turn.
              </p>
            )}
          </div>

          {/* Session Telemetry Aggregate */}
          <div
            data-testid="telemetry-session-totals"
            className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3.5"
          >
            <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
              <span>Session Cumulative Totals</span>
              <span className="font-mono text-zinc-300">
                {sessionTotals.count}{" "}
                {sessionTotals.count === 1 ? "message" : "messages"}
              </span>
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2 py-2">
                <p className="text-[10px] text-zinc-500">Tokens</p>
                <p className="mt-0.5 font-mono text-xs font-semibold text-zinc-200">
                  {sessionTotals.totalTokens.toLocaleString("en-US")}
                </p>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2 py-2">
                <p className="text-[10px] text-zinc-500">Avg Latency</p>
                <p className="mt-0.5 font-mono text-xs font-semibold text-zinc-200">
                  {formatLatencyMs(avgSessionLatencyMs)}
                </p>
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2 py-2">
                <p className="text-[10px] text-zinc-500">Total Cost</p>
                <p className="mt-0.5 font-mono text-xs font-semibold text-emerald-300">
                  {formatUsdCost(sessionTotals.totalCostUsd)}
                </p>
              </div>
            </div>
          </div>
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-zinc-800 px-5 py-3.5">
          <button
            type="button"
            onClick={() => void handleCopyTelemetry()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-indigo-500/50 hover:text-white"
          >
            {isCopied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Copied JSON
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 text-indigo-400" />
                Copy JSON
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700"
          >
            Done
          </button>
        </footer>
      </aside>
    </div>
  );
}
