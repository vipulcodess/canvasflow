"use client";

import type {
  CardAction,
  CardComponent,
  CardTrend,
  CardVariant,
} from "@canvasflow/schemas";
import { ArrowUpRight, Minus, TrendingDown, TrendingUp } from "lucide-react";
import { ComponentFrame } from "./ComponentFrame";

const VARIANT_STYLES: Record<
  CardVariant,
  { panel: string; badge: string }
> = {
  default: {
    panel: "border-zinc-800/90 bg-zinc-950/50",
    badge: "border-zinc-700 bg-zinc-800 text-zinc-200",
  },
  highlight: {
    panel: "border-indigo-500/30 bg-indigo-500/5",
    badge: "border-indigo-500/40 bg-indigo-500/15 text-indigo-300",
  },
  warning: {
    panel: "border-amber-500/30 bg-amber-500/5",
    badge: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  },
  success: {
    panel: "border-emerald-500/30 bg-emerald-500/5",
    badge: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
  },
};

function TrendIndicator({
  trend,
  delta,
}: {
  trend?: CardTrend | null;
  delta?: string | null;
}) {
  if (!trend && !delta) {
    return null;
  }

  const color =
    trend === "up"
      ? "text-emerald-400"
      : trend === "down"
        ? "text-rose-400"
        : "text-zinc-400";

  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${color}`}>
      {trend === "up" ? (
        <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
      ) : trend === "down" ? (
        <TrendingDown className="h-3.5 w-3.5" aria-hidden="true" />
      ) : trend === "neutral" ? (
        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      ) : null}
      {delta ? <span>{delta}</span> : null}
    </span>
  );
}

export interface CardRendererProps {
  component: CardComponent;
  isLive?: boolean;
  onAction?: (action: CardAction, component: CardComponent) => void;
}

export function CardRenderer({
  component,
  isLive = false,
  onAction,
}: CardRendererProps) {
  const { props } = component;
  const variant = props.variant ?? "default";
  const styles = VARIANT_STYLES[variant];

  return (
    <ComponentFrame component={component} isLive={isLive}>
      <div
        data-testid={`card-body-${component.id}`}
        data-variant={variant}
        className={`space-y-4 rounded-xl border p-4 ${styles.panel}`}
      >
        {(props.subtitle || props.badge) ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {props.subtitle ? (
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">
                {props.subtitle}
              </p>
            ) : (
              <span />
            )}
            {props.badge ? (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${styles.badge}`}
              >
                {props.badge}
              </span>
            ) : null}
          </div>
        ) : null}

        {props.body ? (
          <p className="text-sm leading-relaxed text-zinc-200">{props.body}</p>
        ) : null}

        {props.metrics && props.metrics.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {props.metrics.map((metric, idx) => (
              <div
                key={`${metric.label}-${idx}`}
                className="rounded-lg border border-zinc-800/80 bg-zinc-900/70 px-3 py-2.5"
              >
                <p className="text-[11px] font-medium text-zinc-400">{metric.label}</p>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="text-lg font-semibold tabular-nums text-zinc-50">
                    {metric.value}
                  </span>
                  <TrendIndicator trend={metric.trend} delta={metric.delta} />
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {props.tags && props.tags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {props.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400"
              >
                #{tag}
              </span>
            ))}
          </div>
        ) : null}

        {props.actions && props.actions.length > 0 ? (
          <div className="flex flex-wrap gap-2 pt-1">
            {props.actions.map((action, idx) =>
              action.href ? (
                <a
                  key={`${action.label}-${idx}`}
                  href={action.href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500 hover:bg-zinc-800"
                >
                  {action.label}
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
              ) : (
                <button
                  key={`${action.label}-${idx}`}
                  type="button"
                  onClick={() => onAction?.(action, component)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
                >
                  {action.label}
                </button>
              ),
            )}
          </div>
        ) : null}
      </div>
    </ComponentFrame>
  );
}
