"use client";

import type { CardAction, CardComponent, UIComponent } from "@canvasflow/schemas";
import { CardRenderer } from "./CardRenderer";
import { ChartRenderer } from "./ChartRenderer";
import { CodeBlockRenderer } from "./CodeBlockRenderer";
import { DiagramRenderer, type MermaidRenderFn } from "./DiagramRenderer";
import { TableRenderer } from "./TableRenderer";

export interface GenerativeUIRendererProps {
  component: UIComponent;
  isLive?: boolean;
  onCardAction?: (action: CardAction, component: CardComponent) => void;
  renderMermaid?: MermaidRenderFn;
}

function assertUnreachable(value: never): never {
  throw new Error(`Unsupported OpenUI component type: ${JSON.stringify(value)}`);
}

export function GenerativeUIRenderer({
  component,
  isLive = false,
  onCardAction,
  renderMermaid,
}: GenerativeUIRendererProps) {
  switch (component.type) {
    case "chart":
      return <ChartRenderer component={component} isLive={isLive} />;
    case "table":
      return <TableRenderer component={component} isLive={isLive} />;
    case "card":
      return (
        <CardRenderer
          component={component}
          isLive={isLive}
          onAction={onCardAction}
        />
      );
    case "diagram":
      return (
        <DiagramRenderer
          component={component}
          isLive={isLive}
          renderMermaid={renderMermaid}
        />
      );
    case "code":
      return <CodeBlockRenderer component={component} isLive={isLive} />;
    default:
      return assertUnreachable(component);
  }
}
