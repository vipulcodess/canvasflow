"""Unit tests for the incremental OpenUI SSE block parser."""

from __future__ import annotations

import json

from canvasflow_schemas import (
    CardComponent,
    ChartComponent,
    ComponentStreamEvent,
    DiagramComponent,
    TableComponent,
    TextDeltaEvent,
)

from app.chat.parser import OpenUIStreamParser


def _feed_chunks(parser: OpenUIStreamParser, chunks: list[str]) -> list[object]:
    emitted: list[object] = []
    for chunk in chunks:
        emitted.extend(parser.feed(chunk))
    emitted.extend(parser.flush())
    return emitted


def test_parser_streams_prose_and_parses_openui_components() -> None:
    chart_json = json.dumps(
        {
            "id": "cmp_chart_1",
            "type": "chart",
            "title": "Latency",
            "props": {
                "chartType": "bar",
                "xKey": "model",
                "series": [{"key": "ms", "label": "Latency (ms)"}],
                "data": [{"model": "flash", "ms": 210}],
            },
        }
    )
    table_json = json.dumps(
        {
            "id": "cmp_table_1",
            "type": "table",
            "title": "Summary",
            "props": {
                "columns": [{"key": "name", "label": "Name", "type": "text"}],
                "rows": [{"name": "CanvasFlow"}],
            },
        }
    )

    full = (
        "Here is your latency breakdown:\n\n"
        f"```openui\n{chart_json}\n```\n\n"
        "And the summary table:\n"
        f"```openui\n{table_json}\n```\n"
        "All done."
    )

    parser = OpenUIStreamParser()
    events = _feed_chunks(parser, [full[i : i + 7] for i in range(0, len(full), 7)])

    component_events = [e for e in events if isinstance(e, ComponentStreamEvent)]
    text_output = "".join(e.delta for e in events if isinstance(e, TextDeltaEvent))

    assert len(component_events) == 2
    assert isinstance(component_events[0].component, ChartComponent)
    assert component_events[0].component.props.chart_type == "bar"
    assert isinstance(component_events[1].component, TableComponent)
    assert "Here is your latency breakdown:" in text_output
    assert "And the summary table:" in text_output
    assert "All done." in text_output
    assert "cmp_chart_1" not in text_output


def test_parser_handles_eof_closing_fence_without_trailing_newline() -> None:
    card_json = json.dumps(
        {
            "id": "cmp_card_eof",
            "type": "card",
            "title": "Cost Summary",
            "props": {"body": "Optimal routing", "variant": "success"},
        }
    )
    chunks = ["Intro\n", "``", "`open", "ui\n", card_json, "\n``", "`"]
    parser = OpenUIStreamParser()
    events = _feed_chunks(parser, chunks)

    assert len(events) == 2
    assert isinstance(events[0], TextDeltaEvent)
    assert events[0].delta == "Intro\n"
    assert isinstance(events[1], ComponentStreamEvent)
    assert isinstance(events[1].component, CardComponent)
    assert events[1].component.props.variant == "success"


def test_parser_preserves_regular_code_and_non_component_json_fences() -> None:
    text = (
        "```python\nprint('hello')\n```\n\n"
        "```json\n{\"hello\": \"world\"}\n```\n"
    )
    parser = OpenUIStreamParser()
    events = _feed_chunks(parser, [text[i : i + 5] for i in range(0, len(text), 5)])

    assert all(isinstance(e, TextDeltaEvent) for e in events)
    reconstructed = "".join(e.delta for e in events if isinstance(e, TextDeltaEvent))
    assert reconstructed == text


def test_parser_promotes_valid_component_in_json_fence_and_falls_back_on_invalid() -> None:
    diagram_json = json.dumps(
        {
            "id": "cmp_diag_1",
            "type": "diagram",
            "title": "Pipeline",
            "props": {"format": "mermaid", "code": "flowchart LR\n  A-->B"},
        }
    )
    invalid_openui = '{"id": "", "type": "card", "title": "Bad", "props": {}}'
    text = (
        f"```json\n{diagram_json}\n```\n"
        f"```openui\n{invalid_openui}\n```\n"
    )
    parser = OpenUIStreamParser()
    events = _feed_chunks(parser, [text])

    assert len(events) == 2
    assert isinstance(events[0], ComponentStreamEvent)
    assert isinstance(events[0].component, DiagramComponent)
    assert isinstance(events[1], TextDeltaEvent)
    assert invalid_openui in events[1].delta


def test_parser_flushes_unclosed_fence_as_text() -> None:
    raw = '```openui\n{"id": "partial"'
    parser = OpenUIStreamParser()
    events = _feed_chunks(parser, [raw])

    assert len(events) == 1
    assert isinstance(events[0], TextDeltaEvent)
    assert events[0].delta == raw
