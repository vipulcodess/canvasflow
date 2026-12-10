"use client";

import type { UIComponent, UIComponentType } from "@canvasflow/schemas";
import {
  BarChart3,
  Braces,
  Code2,
  GitBranch,
  LayoutGrid,
  Table2,
} from "lucide-react";
import { type ReactNode, useState } from "react";

const TYPE_META: Record<
  UIComponentType,
  { label: string; badgeClass: string; Icon: typeof BarChart3 }
> = {
  chart: {
    label: "Chart",
    badgeClass: "border-indigo-500/30 bg-indigo-500/10 text-indigo-300",
    Icon: BarChart3,
  },
  table: {
    label: "Table",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    Icon: Table2,
  },
  card: {
    label: "Card",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    Icon: LayoutGrid,
  },
  diagram: {
    label: "Diagram",
    badgeClass: "border-sky-500/30 bg-sky-500/10 text-sky-300",
    Icon: GitBranch,
  },
  code: {
    label: "Code",
    badgeClass: "border-purple-500/30 bg-purple-500/10 text-purple-300",
    Icon: Code2,
  },
};

export interface ComponentFrameProps {
  component: UIComponent;
  children: ReactNode;
  isLive?: boolean;
  headerActions?: ReactNode;
  className?: string;
}

export function ComponentFrame({
  component,
  children,
  isLive = false,
  headerActions,
  className = "",
}: ComponentFrameProps) {
  const [showSchema, setShowSchema] = useState(false);
  const { label, badgeClass, Icon } = TYPE_META[component.type];

  return (
    <section
      data-testid={`ui-component-${component.id}`}
      data-component-type={component.type}
      className={`rounded-2xl border border-zinc-800 bg-zinc-900/70 shadow-sm transition hover:border-zinc-700 ${className}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800/80 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}
            >
              <Icon className="h-3 w-3" />
              {label}
            </span>
            {isLive ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                Live
              </span>
            ) : null}
          </div>
          <h3 className="mt-1.5 truncate text-sm font-semibold text-zinc-100">
            {component.title}
          </h3>
          {component.description ? (
            <p className="mt-0.5 text-xs text-zinc-400">{component.description}</p>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {headerActions}
          <button
            type="button"
            onClick={() => setShowSchema((prev) => !prev)}
            aria-pressed={showSchema}
            title="Toggle component JSON"
            className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
          >
            <Braces className="h-3 w-3" />
            {showSchema ? "UI" : "JSON"}
          </button>
        </div>
      </header>

      <div className="p-4">
        {showSchema ? (
          <pre
            data-testid={`ui-component-json-${component.id}`}
            className="max-h-80 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-300"
          >
            {JSON.stringify(component, null, 2)}
          </pre>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
