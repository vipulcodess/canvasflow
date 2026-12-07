/**
 * Runtime validation and type-guard utilities for OpenUI component and stream schemas.
 */

import {
  CARD_TRENDS,
  CARD_VARIANTS,
  CHART_TYPES,
  DIAGRAM_DIRECTIONS,
  DIAGRAM_FORMATS,
  OPENUI_COMPONENT_TYPES,
  TABLE_COLUMN_TYPES,
  type CardAction,
  type CardComponent,
  type CardMetric,
  type CardProps,
  type ChartComponent,
  type ChartDatum,
  type ChartProps,
  type ChartSeries,
  type CodeBlockComponent,
  type CodeBlockProps,
  type DiagramComponent,
  type DiagramProps,
  type TableColumn,
  type TableComponent,
  type TableProps,
  type TableRow,
  type UIComponent,
} from "./components.js";
import type { StreamEvent, TelemetryPayload } from "./events.js";

export class SchemaValidationError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "SchemaValidationError";
    this.path = path;
  }
}

export type ParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: SchemaValidationError };

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertRecord(value: unknown, path: string): PlainRecord {
  if (!isPlainRecord(value)) {
    throw new SchemaValidationError(path, "expected an object");
  }
  return value;
}

function assertAllowedKeys(
  record: PlainRecord,
  allowedKeys: ReadonlySet<string>,
  path: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new SchemaValidationError(`${path}.${key}`, "unknown property");
    }
  }
}

function assertNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new SchemaValidationError(path, "expected a non-empty string");
  }
  return value;
}

function assertTrimmedNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SchemaValidationError(path, "expected a non-whitespace string");
  }
  return value;
}

function assertOptionalNullableString(
  value: unknown,
  path: string,
): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }
  if (typeof value !== "string") {
    throw new SchemaValidationError(path, "expected a string or null");
  }
  return value;
}

function assertOptionalBoolean(
  value: unknown,
  path: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new SchemaValidationError(path, "expected a boolean");
  }
  return value;
}

function assertFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SchemaValidationError(path, "expected a finite number");
  }
  return value;
}

function assertNonNegativeNumber(value: unknown, path: string): number {
  const num = assertFiniteNumber(value, path);
  if (num < 0) {
    throw new SchemaValidationError(path, "expected a non-negative number");
  }
  return num;
}

function assertNonNegativeInteger(value: unknown, path: string): number {
  const num = assertNonNegativeNumber(value, path);
  if (!Number.isInteger(num)) {
    throw new SchemaValidationError(path, "expected a non-negative integer");
  }
  return num;
}

function assertEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new SchemaValidationError(
      path,
      `expected one of: ${allowed.join(", ")}`,
    );
  }
  return value as T;
}

function assertScalarRecord(
  value: unknown,
  path: string,
): Record<string, string | number | boolean | null> {
  const rec = assertRecord(value, path);
  for (const [k, v] of Object.entries(rec)) {
    const validScalar =
      v === null ||
      typeof v === "string" ||
      typeof v === "boolean" ||
      (typeof v === "number" && Number.isFinite(v));
    if (!validScalar) {
      throw new SchemaValidationError(
        `${path}.${k}`,
        "expected string, finite number, boolean, or null",
      );
    }
  }
  return rec as Record<string, string | number | boolean | null>;
}

const COMPONENT_ENVELOPE_KEYS = new Set([
  "id",
  "type",
  "title",
  "description",
  "props",
]);

const CHART_SERIES_KEYS = new Set(["key", "label", "color"]);
const CHART_PROPS_KEYS = new Set([
  "chartType",
  "xKey",
  "series",
  "data",
  "xLabel",
  "yLabel",
  "showLegend",
  "stacked",
]);

function parseChartSeries(value: unknown, path: string): ChartSeries {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, CHART_SERIES_KEYS, path);
  const key = assertNonEmptyString(rec.key, `${path}.key`);
  const label = assertNonEmptyString(rec.label, `${path}.label`);
  const color = assertOptionalNullableString(rec.color, `${path}.color`);
  return {
    key,
    label,
    ...(color !== undefined ? { color } : {}),
  };
}

function parseChartProps(value: unknown, path: string): ChartProps {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, CHART_PROPS_KEYS, path);

  const chartType = assertEnum(rec.chartType, CHART_TYPES, `${path}.chartType`);
  const xKey = assertNonEmptyString(rec.xKey, `${path}.xKey`);

  if (!Array.isArray(rec.series) || rec.series.length === 0) {
    throw new SchemaValidationError(
      `${path}.series`,
      "expected a non-empty array of series definitions",
    );
  }
  const series = rec.series.map((item, idx) =>
    parseChartSeries(item, `${path}.series[${idx}]`),
  );

  if (!Array.isArray(rec.data)) {
    throw new SchemaValidationError(`${path}.data`, "expected an array");
  }
  const data: ChartDatum[] = rec.data.map((row, idx) =>
    assertScalarRecord(row, `${path}.data[${idx}]`),
  );

  const xLabel = assertOptionalNullableString(rec.xLabel, `${path}.xLabel`);
  const yLabel = assertOptionalNullableString(rec.yLabel, `${path}.yLabel`);
  const showLegend = assertOptionalBoolean(
    rec.showLegend,
    `${path}.showLegend`,
  );
  const stacked = assertOptionalBoolean(rec.stacked, `${path}.stacked`);

  return {
    chartType,
    xKey,
    series,
    data,
    ...(xLabel !== undefined ? { xLabel } : {}),
    ...(yLabel !== undefined ? { yLabel } : {}),
    ...(showLegend !== undefined ? { showLegend } : {}),
    ...(stacked !== undefined ? { stacked } : {}),
  };
}

const TABLE_COLUMN_KEYS = new Set([
  "key",
  "label",
  "type",
  "sortable",
  "editable",
]);
const TABLE_PROPS_KEYS = new Set([
  "columns",
  "rows",
  "editable",
  "exportable",
  "caption",
]);

function parseTableColumn(value: unknown, path: string): TableColumn {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, TABLE_COLUMN_KEYS, path);
  const key = assertNonEmptyString(rec.key, `${path}.key`);
  const label = assertNonEmptyString(rec.label, `${path}.label`);
  const type =
    rec.type !== undefined
      ? assertEnum(rec.type, TABLE_COLUMN_TYPES, `${path}.type`)
      : undefined;
  const sortable = assertOptionalBoolean(rec.sortable, `${path}.sortable`);
  const editable = assertOptionalBoolean(rec.editable, `${path}.editable`);

  return {
    key,
    label,
    ...(type !== undefined ? { type } : {}),
    ...(sortable !== undefined ? { sortable } : {}),
    ...(editable !== undefined ? { editable } : {}),
  };
}

function parseTableProps(value: unknown, path: string): TableProps {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, TABLE_PROPS_KEYS, path);

  if (!Array.isArray(rec.columns) || rec.columns.length === 0) {
    throw new SchemaValidationError(
      `${path}.columns`,
      "expected a non-empty array of columns",
    );
  }
  const columns = rec.columns.map((col, idx) =>
    parseTableColumn(col, `${path}.columns[${idx}]`),
  );

  if (!Array.isArray(rec.rows)) {
    throw new SchemaValidationError(`${path}.rows`, "expected an array");
  }
  const rows: TableRow[] = rec.rows.map((row, idx) =>
    assertScalarRecord(row, `${path}.rows[${idx}]`),
  );

  const editable = assertOptionalBoolean(rec.editable, `${path}.editable`);
  const exportable = assertOptionalBoolean(
    rec.exportable,
    `${path}.exportable`,
  );
  const caption = assertOptionalNullableString(rec.caption, `${path}.caption`);

  return {
    columns,
    rows,
    ...(editable !== undefined ? { editable } : {}),
    ...(exportable !== undefined ? { exportable } : {}),
    ...(caption !== undefined ? { caption } : {}),
  };
}

const CARD_METRIC_KEYS = new Set(["label", "value", "delta", "trend"]);
const CARD_ACTION_KEYS = new Set(["label", "href", "actionId"]);
const CARD_PROPS_KEYS = new Set([
  "subtitle",
  "body",
  "variant",
  "badge",
  "metrics",
  "tags",
  "actions",
]);

function parseCardMetric(value: unknown, path: string): CardMetric {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, CARD_METRIC_KEYS, path);
  const label = assertNonEmptyString(rec.label, `${path}.label`);
  const metricValue = assertNonEmptyString(rec.value, `${path}.value`);
  const delta = assertOptionalNullableString(rec.delta, `${path}.delta`);
  const trend =
    rec.trend !== undefined && rec.trend !== null
      ? assertEnum(rec.trend, CARD_TRENDS, `${path}.trend`)
      : rec.trend;

  return {
    label,
    value: metricValue,
    ...(delta !== undefined ? { delta } : {}),
    ...(trend !== undefined ? { trend } : {}),
  };
}

function parseCardAction(value: unknown, path: string): CardAction {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, CARD_ACTION_KEYS, path);
  const label = assertNonEmptyString(rec.label, `${path}.label`);
  const href = assertOptionalNullableString(rec.href, `${path}.href`);
  const actionId = assertOptionalNullableString(
    rec.actionId,
    `${path}.actionId`,
  );

  return {
    label,
    ...(href !== undefined ? { href } : {}),
    ...(actionId !== undefined ? { actionId } : {}),
  };
}

function parseCardProps(value: unknown, path: string): CardProps {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, CARD_PROPS_KEYS, path);

  const subtitle = assertOptionalNullableString(
    rec.subtitle,
    `${path}.subtitle`,
  );
  const body = assertOptionalNullableString(rec.body, `${path}.body`);
  const variant =
    rec.variant !== undefined
      ? assertEnum(rec.variant, CARD_VARIANTS, `${path}.variant`)
      : undefined;
  const badge = assertOptionalNullableString(rec.badge, `${path}.badge`);

  let metrics: CardMetric[] | undefined;
  if (rec.metrics !== undefined) {
    if (!Array.isArray(rec.metrics)) {
      throw new SchemaValidationError(`${path}.metrics`, "expected an array");
    }
    metrics = rec.metrics.map((m, idx) =>
      parseCardMetric(m, `${path}.metrics[${idx}]`),
    );
  }

  let tags: string[] | undefined;
  if (rec.tags !== undefined) {
    if (!Array.isArray(rec.tags)) {
      throw new SchemaValidationError(`${path}.tags`, "expected an array");
    }
    tags = rec.tags.map((tag, idx) =>
      assertNonEmptyString(tag, `${path}.tags[${idx}]`),
    );
  }

  let actions: CardAction[] | undefined;
  if (rec.actions !== undefined) {
    if (!Array.isArray(rec.actions)) {
      throw new SchemaValidationError(`${path}.actions`, "expected an array");
    }
    actions = rec.actions.map((action, idx) =>
      parseCardAction(action, `${path}.actions[${idx}]`),
    );
  }

  return {
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(variant !== undefined ? { variant } : {}),
    ...(badge !== undefined ? { badge } : {}),
    ...(metrics !== undefined ? { metrics } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(actions !== undefined ? { actions } : {}),
  };
}

const DIAGRAM_PROPS_KEYS = new Set(["format", "code", "caption", "direction"]);

function parseDiagramProps(value: unknown, path: string): DiagramProps {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, DIAGRAM_PROPS_KEYS, path);

  const format =
    rec.format !== undefined
      ? assertEnum(rec.format, DIAGRAM_FORMATS, `${path}.format`)
      : undefined;
  const code = assertTrimmedNonEmptyString(rec.code, `${path}.code`);
  const caption = assertOptionalNullableString(rec.caption, `${path}.caption`);
  const direction =
    rec.direction !== undefined && rec.direction !== null
      ? assertEnum(rec.direction, DIAGRAM_DIRECTIONS, `${path}.direction`)
      : rec.direction;

  return {
    code,
    ...(format !== undefined ? { format } : {}),
    ...(caption !== undefined ? { caption } : {}),
    ...(direction !== undefined ? { direction } : {}),
  };
}

const CODE_BLOCK_PROPS_KEYS = new Set([
  "language",
  "code",
  "filename",
  "highlightLines",
  "showLineNumbers",
  "executable",
]);

function parseCodeBlockProps(value: unknown, path: string): CodeBlockProps {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, CODE_BLOCK_PROPS_KEYS, path);

  const language = assertNonEmptyString(rec.language, `${path}.language`);
  if (typeof rec.code !== "string") {
    throw new SchemaValidationError(`${path}.code`, "expected a string");
  }
  const filename = assertOptionalNullableString(
    rec.filename,
    `${path}.filename`,
  );

  let highlightLines: number[] | undefined;
  if (rec.highlightLines !== undefined) {
    if (!Array.isArray(rec.highlightLines)) {
      throw new SchemaValidationError(
        `${path}.highlightLines`,
        "expected an array",
      );
    }
    highlightLines = rec.highlightLines.map((line, idx) => {
      const n = assertFiniteNumber(line, `${path}.highlightLines[${idx}]`);
      if (!Number.isInteger(n) || n < 1) {
        throw new SchemaValidationError(
          `${path}.highlightLines[${idx}]`,
          "expected a positive 1-based integer line number",
        );
      }
      return n;
    });
  }

  const showLineNumbers = assertOptionalBoolean(
    rec.showLineNumbers,
    `${path}.showLineNumbers`,
  );
  const executable = assertOptionalBoolean(
    rec.executable,
    `${path}.executable`,
  );

  return {
    language,
    code: rec.code,
    ...(filename !== undefined ? { filename } : {}),
    ...(highlightLines !== undefined ? { highlightLines } : {}),
    ...(showLineNumbers !== undefined ? { showLineNumbers } : {}),
    ...(executable !== undefined ? { executable } : {}),
  };
}

export function parseUIComponent(
  input: unknown,
  path = "component",
): UIComponent {
  const rec = assertRecord(input, path);
  assertAllowedKeys(rec, COMPONENT_ENVELOPE_KEYS, path);

  const id = assertNonEmptyString(rec.id, `${path}.id`);
  const type = assertEnum(rec.type, OPENUI_COMPONENT_TYPES, `${path}.type`);
  const title = assertNonEmptyString(rec.title, `${path}.title`);
  const description = assertOptionalNullableString(
    rec.description,
    `${path}.description`,
  );

  const base = {
    id,
    title,
    ...(description !== undefined ? { description } : {}),
  };

  switch (type) {
    case "chart":
      return {
        ...base,
        type: "chart",
        props: parseChartProps(rec.props, `${path}.props`),
      };
    case "table":
      return {
        ...base,
        type: "table",
        props: parseTableProps(rec.props, `${path}.props`),
      };
    case "card":
      return {
        ...base,
        type: "card",
        props: parseCardProps(rec.props, `${path}.props`),
      };
    case "diagram":
      return {
        ...base,
        type: "diagram",
        props: parseDiagramProps(rec.props, `${path}.props`),
      };
    case "code":
      return {
        ...base,
        type: "code",
        props: parseCodeBlockProps(rec.props, `${path}.props`),
      };
  }
}

export function safeParseUIComponent(input: unknown): ParseResult<UIComponent> {
  try {
    return { success: true, data: parseUIComponent(input) };
  } catch (err) {
    if (err instanceof SchemaValidationError) {
      return { success: false, error: err };
    }
    throw err;
  }
}

const TELEMETRY_KEYS = new Set([
  "model",
  "routerModel",
  "latencyMs",
  "promptTokens",
  "completionTokens",
  "totalTokens",
  "estimatedCostUsd",
]);

function parseTelemetryPayload(value: unknown, path: string): TelemetryPayload {
  const rec = assertRecord(value, path);
  assertAllowedKeys(rec, TELEMETRY_KEYS, path);

  const model = assertNonEmptyString(rec.model, `${path}.model`);
  const routerModel = assertOptionalNullableString(
    rec.routerModel,
    `${path}.routerModel`,
  );
  const latencyMs = assertNonNegativeNumber(rec.latencyMs, `${path}.latencyMs`);
  const promptTokens = assertNonNegativeInteger(
    rec.promptTokens,
    `${path}.promptTokens`,
  );
  const completionTokens = assertNonNegativeInteger(
    rec.completionTokens,
    `${path}.completionTokens`,
  );
  const totalTokens = assertNonNegativeInteger(
    rec.totalTokens,
    `${path}.totalTokens`,
  );
  const estimatedCostUsd = assertNonNegativeNumber(
    rec.estimatedCostUsd,
    `${path}.estimatedCostUsd`,
  );

  return {
    model,
    ...(routerModel !== undefined ? { routerModel } : {}),
    latencyMs,
    promptTokens,
    completionTokens,
    totalTokens,
    estimatedCostUsd,
  };
}

export function parseStreamEvent(input: unknown, path = "event"): StreamEvent {
  const rec = assertRecord(input, path);
  const type = rec.type;

  switch (type) {
    case "text_delta": {
      assertAllowedKeys(rec, new Set(["type", "delta"]), path);
      if (typeof rec.delta !== "string") {
        throw new SchemaValidationError(`${path}.delta`, "expected a string");
      }
      return { type: "text_delta", delta: rec.delta };
    }
    case "component": {
      assertAllowedKeys(rec, new Set(["type", "component"]), path);
      return {
        type: "component",
        component: parseUIComponent(rec.component, `${path}.component`),
      };
    }
    case "telemetry": {
      assertAllowedKeys(rec, new Set(["type", "telemetry"]), path);
      return {
        type: "telemetry",
        telemetry: parseTelemetryPayload(rec.telemetry, `${path}.telemetry`),
      };
    }
    case "error": {
      assertAllowedKeys(rec, new Set(["type", "message", "code"]), path);
      const message = assertNonEmptyString(rec.message, `${path}.message`);
      const code = assertOptionalNullableString(rec.code, `${path}.code`);
      return {
        type: "error",
        message,
        ...(code !== undefined ? { code } : {}),
      };
    }
    case "done": {
      assertAllowedKeys(rec, new Set(["type", "finishReason"]), path);
      const finishReason = assertOptionalNullableString(
        rec.finishReason,
        `${path}.finishReason`,
      );
      return {
        type: "done",
        ...(finishReason !== undefined ? { finishReason } : {}),
      };
    }
    default:
      throw new SchemaValidationError(
        `${path}.type`,
        "expected one of: text_delta, component, telemetry, error, done",
      );
  }
}

export function safeParseStreamEvent(input: unknown): ParseResult<StreamEvent> {
  try {
    return { success: true, data: parseStreamEvent(input) };
  } catch (err) {
    if (err instanceof SchemaValidationError) {
      return { success: false, error: err };
    }
    throw err;
  }
}

export function isChartComponent(
  component: UIComponent,
): component is ChartComponent {
  return component.type === "chart";
}

export function isTableComponent(
  component: UIComponent,
): component is TableComponent {
  return component.type === "table";
}

export function isCardComponent(
  component: UIComponent,
): component is CardComponent {
  return component.type === "card";
}

export function isDiagramComponent(
  component: UIComponent,
): component is DiagramComponent {
  return component.type === "diagram";
}

export function isCodeBlockComponent(
  component: UIComponent,
): component is CodeBlockComponent {
  return component.type === "code";
}
