import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  OPENUI_COMPONENT_TYPES,
  SchemaValidationError,
  STREAM_EVENT_TYPES,
  isCardComponent,
  isChartComponent,
  isCodeBlockComponent,
  isDiagramComponent,
  isTableComponent,
  parseStreamEvent,
  parseUIComponent,
  safeParseStreamEvent,
  safeParseUIComponent,
} from "../dist/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "openui_samples.json"), "utf8"),
);

test("exports all five OpenUI component types and stream event types", () => {
  assert.deepEqual(OPENUI_COMPONENT_TYPES, [
    "chart",
    "table",
    "card",
    "diagram",
    "code",
  ]);
  assert.deepEqual(STREAM_EVENT_TYPES, [
    "text_delta",
    "component",
    "telemetry",
    "error",
    "done",
  ]);
});

test("parses all valid OpenUI component fixtures and narrows types via guards", () => {
  const parsed = fixtures.validComponents.map((item) => parseUIComponent(item));
  assert.equal(parsed.length, 5);

  assert.ok(isChartComponent(parsed[0]));
  assert.equal(parsed[0].props.chartType, "bar");
  assert.equal(parsed[0].props.series.length, 2);

  assert.ok(isTableComponent(parsed[1]));
  assert.equal(parsed[1].props.columns.length, 3);
  assert.equal(parsed[1].props.rows.length, 2);

  assert.ok(isCardComponent(parsed[2]));
  assert.equal(parsed[2].props.metrics?.length, 2);

  assert.ok(isDiagramComponent(parsed[3]));
  assert.equal(parsed[3].props.format, "mermaid");

  assert.ok(isCodeBlockComponent(parsed[4]));
  assert.deepEqual(parsed[4].props.highlightLines, [1, 3]);
});

test("parses all valid SSE stream event fixtures", () => {
  const events = fixtures.validEvents.map((event) => parseStreamEvent(event));
  assert.deepEqual(
    events.map((event) => event.type),
    ["text_delta", "component", "telemetry", "error", "done"],
  );
  assert.equal(events[2].type, "telemetry");
  if (events[2].type === "telemetry") {
    assert.equal(events[2].telemetry.totalTokens, 660);
  }
});

test("rejects invalid OpenUI component fixtures with SchemaValidationError", () => {
  for (const invalid of fixtures.invalidComponents) {
    const result = safeParseUIComponent(invalid);
    assert.equal(result.success, false, `Expected failure for ${invalid.id}`);
    assert.ok(result.error instanceof SchemaValidationError);
    assert.throws(() => parseUIComponent(invalid), SchemaValidationError);
  }
});

test("rejects invalid SSE stream event fixtures with SchemaValidationError", () => {
  for (const invalid of fixtures.invalidEvents) {
    const result = safeParseStreamEvent(invalid);
    assert.equal(result.success, false);
    assert.ok(result.error instanceof SchemaValidationError);
    assert.throws(() => parseStreamEvent(invalid), SchemaValidationError);
  }
});

test("rejects non-finite numbers and boolean highlight lines", () => {
  const badChart = {
    id: "cmp_nan",
    type: "chart",
    title: "NaN Test",
    props: {
      chartType: "line",
      xKey: "x",
      series: [{ key: "y", label: "Y" }],
      data: [{ x: "a", y: Number.NaN }],
    },
  };
  assert.equal(safeParseUIComponent(badChart).success, false);

  const badCode = {
    id: "cmp_bool_line",
    type: "code",
    title: "Bool line",
    props: {
      language: "python",
      code: "print(1)",
      highlightLines: [true],
    },
  };
  assert.equal(safeParseUIComponent(badCode).success, false);
});

test("accepts minimal valid payloads with optional props omitted and reports error paths", () => {
  const minimalCard = parseUIComponent({
    id: "card_min",
    type: "card",
    title: "Minimal Card",
    props: {},
  });
  assert.equal(minimalCard.type, "card");

  const minimalTable = parseUIComponent({
    id: "table_min",
    type: "table",
    title: "Minimal Table",
    props: {
      columns: [{ key: "name", label: "Name" }],
      rows: [],
    },
  });
  assert.equal(minimalTable.type, "table");

  const invalid = safeParseUIComponent({
    id: "chart_bad_series",
    type: "chart",
    title: "Bad Series",
    props: {
      chartType: "line",
      xKey: "x",
      series: [{ key: "", label: "Y" }],
      data: [],
    },
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.equal(invalid.error.path, "component.props.series[0].key");
  }
});
