"use client";

import type { DiagramComponent } from "@canvasflow/schemas";
import { Code2, Eye } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ComponentFrame } from "./ComponentFrame";

export type MermaidRenderFn = (code: string, diagramId: string) => Promise<string>;

async function defaultRenderMermaid(code: string, diagramId: string): Promise<string> {
  const mermaidModule = await import("mermaid");
  const mermaid = mermaidModule.default;
  mermaid.initialize({
    startOnLoad: false,
    theme: "dark",
    securityLevel: "strict",
  });
  const result = await mermaid.render(diagramId, code);
  return result.svg;
}

interface RenderResult {
  code: string;
  svg: string | null;
  error: string | null;
}

export interface DiagramRendererProps {
  component: DiagramComponent;
  isLive?: boolean;
  renderMermaid?: MermaidRenderFn;
}

export function DiagramRenderer({
  component,
  isLive = false,
  renderMermaid = defaultRenderMermaid,
}: DiagramRendererProps) {
  const { code, caption, direction, format = "mermaid" } = component.props;
  const reactId = useId();
  const safeDomId = `canvasflow-mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [showSource, setShowSource] = useState(false);
  const [result, setResult] = useState<RenderResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    renderMermaid(code, safeDomId)
      .then((svg) => {
        if (!cancelled) {
          setResult({ code, svg, error: null });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setResult({
            code,
            svg: null,
            error: err instanceof Error ? err.message : "Unable to render diagram preview",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, renderMermaid, safeDomId]);

  const currentResult = result?.code === code ? result : null;
  const hasSvg = Boolean(currentResult?.svg && currentResult.svg.includes("<svg"));

  return (
    <ComponentFrame
      component={component}
      isLive={isLive}
      headerActions={
        <button
          type="button"
          onClick={() => setShowSource((prev) => !prev)}
          className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
        >
          {showSource ? (
            <>
              <Eye className="h-3 w-3" />
              Preview
            </>
          ) : (
            <>
              <Code2 className="h-3 w-3" />
              Source
            </>
          )}
        </button>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
          <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono uppercase text-sky-300">
            {format}
          </span>
          {direction ? (
            <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-zinc-300">
              Direction: {direction}
            </span>
          ) : null}
        </div>

        {showSource ? (
          <pre
            data-testid={`diagram-source-${component.id}`}
            className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200"
          >
            {code}
          </pre>
        ) : hasSvg && currentResult?.svg ? (
          <div
            data-testid={`diagram-svg-${component.id}`}
            className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950/80 p-4 [&_svg]:mx-auto [&_svg]:max-w-full"
            dangerouslySetInnerHTML={{ __html: currentResult.svg }}
          />
        ) : (
          <div
            data-testid={`diagram-fallback-${component.id}`}
            className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/80 p-3"
          >
            <p className="text-[11px] text-zinc-400">
              {currentResult?.error
                ? "Mermaid source preview (interactive SVG unavailable in this environment):"
                : "Rendering Mermaid diagram..."}
            </p>
            <pre className="overflow-x-auto font-mono text-xs text-sky-200/90">
              {code}
            </pre>
          </div>
        )}

        {caption ? (
          <p className="text-xs text-zinc-400">{caption}</p>
        ) : null}
      </div>
    </ComponentFrame>
  );
}
