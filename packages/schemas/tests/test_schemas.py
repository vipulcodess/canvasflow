"""Pytest suite for shared OpenUI component and stream event Pydantic schemas."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from canvasflow_schemas import (
    OPENUI_COMPONENT_TYPES,
    STREAM_EVENT_TYPES,
    CardComponent,
    CardMetric,
    CardProps,
    ChartComponent,
    ChartProps,
    ChartSeries,
    CodeBlockComponent,
    CodeBlockProps,
    ComponentStreamEvent,
    DiagramComponent,
    DiagramProps,
    DoneStreamEvent,
    ErrorStreamEvent,
    TableColumn,
    TableComponent,
    TableProps,
    TelemetryPayload,
    TelemetryStreamEvent,
    TextDeltaEvent,
    parse_stream_event,
    parse_ui_component,
)

FIXTURES_PATH = Path(__file__).parent / "fixtures" / "openui_samples.json"
FIXTURES: dict[str, list[dict[str, Any]]] = json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))


def test_supported_constants_match_expected() -> None:
    assert OPENUI_COMPONENT_TYPES == ("chart", "table", "card", "diagram", "code")
    assert STREAM_EVENT_TYPES == ("text_delta", "component", "telemetry", "error", "done")


def test_valid_components_from_shared_fixtures() -> None:
    parsed = [parse_ui_component(item) for item in FIXTURES["validComponents"]]
    assert len(parsed) == 5

    assert isinstance(parsed[0], ChartComponent)
    assert parsed[0].props.chart_type == "bar"
    assert parsed[0].props.data[0]["cached"] is True

    assert isinstance(parsed[1], TableComponent)
    assert [col.key for col in parsed[1].props.columns] == ["model", "latencyMs", "tier"]

    assert isinstance(parsed[2], CardComponent)
    assert parsed[2].props.variant == "highlight"
    assert len(parsed[2].props.metrics) == 2

    assert isinstance(parsed[3], DiagramComponent)
    assert parsed[3].props.format == "mermaid"
    assert parsed[3].props.direction == "LR"

    assert isinstance(parsed[4], CodeBlockComponent)
    assert parsed[4].props.highlight_lines == [1, 3]


def test_valid_events_from_shared_fixtures() -> None:
    events = [parse_stream_event(item) for item in FIXTURES["validEvents"]]
    assert isinstance(events[0], TextDeltaEvent)
    assert isinstance(events[1], ComponentStreamEvent)
    assert isinstance(events[1].component, CardComponent)
    assert isinstance(events[2], TelemetryStreamEvent)
    assert events[2].telemetry.total_tokens == 660
    assert isinstance(events[3], ErrorStreamEvent)
    assert events[3].code == "OPENROUTER_TIMEOUT"
    assert isinstance(events[4], DoneStreamEvent)
    assert events[4].finish_reason == "stop"


@pytest.mark.parametrize("payload", FIXTURES["invalidComponents"])
def test_rejects_invalid_component_fixtures(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        parse_ui_component(payload)


@pytest.mark.parametrize("payload", FIXTURES["invalidEvents"])
def test_rejects_invalid_event_fixtures(payload: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        parse_stream_event(payload)


def test_snake_case_construction_serializes_to_camel_case_json() -> None:
    chart = ChartComponent(
        id="cmp_py_chart",
        title="Latency",
        props=ChartProps(
            chart_type="line",
            x_key="step",
            series=[ChartSeries(key="ms", label="Latency (ms)")],
            data=[{"step": "1", "ms": 240}],
            x_label="Step",
            y_label="ms",
            show_legend=False,
            stacked=True,
        ),
    )
    dumped = chart.model_dump(mode="json")
    assert dumped["props"]["chartType"] == "line"
    assert dumped["props"]["xKey"] == "step"
    assert dumped["props"]["xLabel"] == "Step"
    assert dumped["props"]["showLegend"] is False
    assert dumped["props"]["stacked"] is True

    roundtrip = parse_ui_component(json.loads(chart.model_dump_json()))
    assert roundtrip == chart


def test_default_values_for_table_card_diagram_code() -> None:
    table = TableComponent(
        id="t1",
        title="T",
        props=TableProps(columns=[TableColumn(key="a", label="A")], rows=[]),
    )
    assert table.props.editable is True
    assert table.props.exportable is True
    assert table.props.columns[0].type == "text"

    card = CardComponent(
        id="c1",
        title="C",
        props=CardProps(metrics=[CardMetric(label="RPS", value="120")]),
    )
    assert card.props.variant == "default"
    assert card.props.tags == []
    assert card.props.actions == []

    diagram = DiagramComponent(
        id="d1",
        title="D",
        props=DiagramProps(code="graph TD; A-->B;"),
    )
    assert diagram.props.format == "mermaid"

    code = CodeBlockComponent(
        id="code1",
        title="Snippet",
        props=CodeBlockProps(language="typescript", code="export const x = 1;"),
    )
    assert code.props.show_line_numbers is True
    assert code.props.executable is False
    assert code.props.highlight_lines == []


def test_rejects_boolean_in_numeric_fields() -> None:
    with pytest.raises(ValidationError):
        CodeBlockComponent(
            id="c_bool",
            title="Bad line",
            props=CodeBlockProps(
                language="python",
                code="pass",
                highlight_lines=[True],
            ),
        )

    with pytest.raises(ValidationError):
        TelemetryPayload(
            model="openai/gpt-4o-mini",
            latency_ms=False,
            prompt_tokens=10,
            completion_tokens=10,
            total_tokens=20,
            estimated_cost_usd=0.001,
        )
