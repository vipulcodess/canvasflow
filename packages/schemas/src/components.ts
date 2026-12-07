/**
 * Shared OpenUI component schema definitions for CanvasFlow.
 * Mirrors the Pydantic models in `packages/schemas/python/canvasflow_schemas/components.py`.
 */

export const OPENUI_COMPONENT_TYPES = [
  "chart",
  "table",
  "card",
  "diagram",
  "code",
] as const;

export type UIComponentType = (typeof OPENUI_COMPONENT_TYPES)[number];

export const CHART_TYPES = ["line", "bar", "area", "pie", "scatter"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export type ChartDatumValue = string | number | boolean | null;
export type ChartDatum = Record<string, ChartDatumValue>;

export interface ChartSeries {
  key: string;
  label: string;
  color?: string | null;
}

export interface ChartProps {
  chartType: ChartType;
  xKey: string;
  series: ChartSeries[];
  data: ChartDatum[];
  xLabel?: string | null;
  yLabel?: string | null;
  showLegend?: boolean;
  stacked?: boolean;
}

export interface ChartComponent {
  id: string;
  type: "chart";
  title: string;
  description?: string | null;
  props: ChartProps;
}

export const TABLE_COLUMN_TYPES = [
  "text",
  "number",
  "boolean",
  "date",
  "badge",
] as const;

export type TableColumnType = (typeof TABLE_COLUMN_TYPES)[number];
export type TableCellValue = string | number | boolean | null;
export type TableRow = Record<string, TableCellValue>;

export interface TableColumn {
  key: string;
  label: string;
  type?: TableColumnType;
  sortable?: boolean;
  editable?: boolean;
}

export interface TableProps {
  columns: TableColumn[];
  rows: TableRow[];
  editable?: boolean;
  exportable?: boolean;
  caption?: string | null;
}

export interface TableComponent {
  id: string;
  type: "table";
  title: string;
  description?: string | null;
  props: TableProps;
}

export const CARD_VARIANTS = [
  "default",
  "highlight",
  "warning",
  "success",
] as const;
export type CardVariant = (typeof CARD_VARIANTS)[number];

export const CARD_TRENDS = ["up", "down", "neutral"] as const;
export type CardTrend = (typeof CARD_TRENDS)[number];

export interface CardMetric {
  label: string;
  value: string;
  delta?: string | null;
  trend?: CardTrend | null;
}

export interface CardAction {
  label: string;
  href?: string | null;
  actionId?: string | null;
}

export interface CardProps {
  subtitle?: string | null;
  body?: string | null;
  variant?: CardVariant;
  badge?: string | null;
  metrics?: CardMetric[];
  tags?: string[];
  actions?: CardAction[];
}

export interface CardComponent {
  id: string;
  type: "card";
  title: string;
  description?: string | null;
  props: CardProps;
}

export const DIAGRAM_FORMATS = ["mermaid"] as const;
export type DiagramFormat = (typeof DIAGRAM_FORMATS)[number];

export const DIAGRAM_DIRECTIONS = ["TB", "TD", "BT", "RL", "LR"] as const;
export type DiagramDirection = (typeof DIAGRAM_DIRECTIONS)[number];

export interface DiagramProps {
  format?: DiagramFormat;
  code: string;
  caption?: string | null;
  direction?: DiagramDirection | null;
}

export interface DiagramComponent {
  id: string;
  type: "diagram";
  title: string;
  description?: string | null;
  props: DiagramProps;
}

export interface CodeBlockProps {
  language: string;
  code: string;
  filename?: string | null;
  highlightLines?: number[];
  showLineNumbers?: boolean;
  executable?: boolean;
}

export interface CodeBlockComponent {
  id: string;
  type: "code";
  title: string;
  description?: string | null;
  props: CodeBlockProps;
}

export type UIComponent =
  | ChartComponent
  | TableComponent
  | CardComponent
  | DiagramComponent
  | CodeBlockComponent;

/** Backwards-compatible alias for streamed UI components. */
export type UIComponentEvent = UIComponent;
