"use client";

import type { CodeBlockComponent } from "@canvasflow/schemas";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { ComponentFrame } from "./ComponentFrame";

export interface CodeBlockRendererProps {
  component: CodeBlockComponent;
  isLive?: boolean;
}

export function CodeBlockRenderer({
  component,
  isLive = false,
}: CodeBlockRendererProps) {
  const { language, code, filename, highlightLines, showLineNumbers = true } =
    component.props;
  const [copied, setCopied] = useState(false);

  const lines = code.split("\n");
  const highlighted = new Set(highlightLines ?? []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API may be unavailable in non-secure contexts
    }
  }

  return (
    <ComponentFrame
      component={component}
      isLive={isLive}
      headerActions={
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              Copy
            </>
          )}
        </button>
      }
    >
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
        <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/70 px-3 py-1.5 text-[11px] text-zinc-400">
          <span className="font-mono">{filename ?? "snippet"}</span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
            {language}
          </span>
        </div>
        <div className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
          {lines.map((line, idx) => {
            const lineNumber = idx + 1;
            const isHighlighted = highlighted.has(lineNumber);
            return (
              <div
                key={lineNumber}
                data-highlighted={isHighlighted ? "true" : undefined}
                className={`flex gap-3 px-1.5 ${
                  isHighlighted ? "rounded bg-indigo-500/15 text-zinc-100" : "text-zinc-300"
                }`}
              >
                {showLineNumbers ? (
                  <span className="w-6 shrink-0 select-none text-right text-zinc-600">
                    {lineNumber}
                  </span>
                ) : null}
                <span className="whitespace-pre">{line || " "}</span>
              </div>
            );
          })}
        </div>
      </div>
    </ComponentFrame>
  );
}
