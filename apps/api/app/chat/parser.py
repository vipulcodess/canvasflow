"""Incremental parser that splits streamed LLM output into text deltas and OpenUI components."""

from __future__ import annotations

import json
import re
from typing import Any

from canvasflow_schemas import ComponentStreamEvent, TextDeltaEvent, parse_ui_component
from pydantic import ValidationError

ParsedStreamItem = TextDeltaEvent | ComponentStreamEvent

_SUPPORTED_FENCE_TAGS: tuple[str, ...] = ("openui", "canvasflow", "json")
_FENCE_OPEN_RE = re.compile(r"^(`{3,})\s*(openui|canvasflow|json)\s*\r?$", re.IGNORECASE)
_FENCE_TAG_CANDIDATE_RE = re.compile(r"^`{3,}\s*([a-zA-Z]*)\s*\r?$")


def _could_be_fence_opener(prefix: str) -> bool:
    """Return True if a line prefix (without newline) might grow into a supported fence opener."""
    if not prefix:
        return True
    stripped = prefix.rstrip("\r")
    if all(ch == "`" for ch in stripped):
        return True
    match = _FENCE_TAG_CANDIDATE_RE.match(stripped)
    if not match:
        return False
    tag_prefix = match.group(1).lower()
    if not tag_prefix:
        return True
    return any(tag.startswith(tag_prefix) for tag in _SUPPORTED_FENCE_TAGS)


def _is_closing_fence(line: str, min_backticks: int) -> bool:
    stripped = line.rstrip("\r").strip()
    if len(stripped) < min_backticks:
        return False
    return all(ch == "`" for ch in stripped)


def _coalesce_events(events: list[ParsedStreamItem]) -> list[ParsedStreamItem]:
    merged: list[ParsedStreamItem] = []
    for event in events:
        if isinstance(event, TextDeltaEvent):
            if not event.delta:
                continue
            if merged and isinstance(merged[-1], TextDeltaEvent):
                merged[-1] = TextDeltaEvent(delta=merged[-1].delta + event.delta)
            else:
                merged.append(event)
        else:
            merged.append(event)
    return merged


def _parse_component_block(body: str, *, allow_list: bool) -> list[ComponentStreamEvent] | None:
    text = body.strip()
    if not text:
        return None
    try:
        decoded: Any = json.loads(text)
    except ValueError:
        return None

    if isinstance(decoded, list):
        if not allow_list or not decoded:
            return None
        components: list[ComponentStreamEvent] = []
        for item in decoded:
            try:
                components.append(ComponentStreamEvent(component=parse_ui_component(item)))
            except ValidationError:
                return None
        return components

    if not isinstance(decoded, dict):
        return None
    try:
        component = parse_ui_component(decoded)
    except ValidationError:
        return None
    return [ComponentStreamEvent(component=component)]


class OpenUIStreamParser:
    """Stateful incremental parser turning streamed text chunks into OpenUI SSE events."""

    def __init__(self) -> None:
        self._at_line_start = True
        self._line_buffer = ""
        self._in_fence = False
        self._fence_ticks = 0
        self._fence_tag = ""
        self._fence_opener = ""
        self._fence_lines: list[str] = []
        self._fence_line_buffer = ""

    def feed(self, delta: str) -> list[ParsedStreamItem]:
        """Consume a streamed text delta and emit ready text_delta / component events."""
        if not delta:
            return []

        events: list[ParsedStreamItem] = []
        idx = 0
        length = len(delta)

        while idx < length:
            if self._in_fence:
                newline_idx = delta.find("\n", idx)
                if newline_idx == -1:
                    self._fence_line_buffer += delta[idx:]
                    break

                line = self._fence_line_buffer + delta[idx:newline_idx]
                self._fence_line_buffer = ""
                idx = newline_idx + 1

                if _is_closing_fence(line, self._fence_ticks):
                    events.extend(self._finalize_fence(closing_line=f"{line}\n"))
                else:
                    self._fence_lines.append(f"{line}\n")
                continue

            if not self._at_line_start:
                newline_idx = delta.find("\n", idx)
                if newline_idx == -1:
                    events.append(TextDeltaEvent(delta=delta[idx:]))
                    break
                events.append(TextDeltaEvent(delta=delta[idx : newline_idx + 1]))
                self._at_line_start = True
                idx = newline_idx + 1
                continue

            newline_idx = delta.find("\n", idx)
            if newline_idx == -1:
                self._line_buffer += delta[idx:]
                if not _could_be_fence_opener(self._line_buffer):
                    events.append(TextDeltaEvent(delta=self._line_buffer))
                    self._line_buffer = ""
                    self._at_line_start = False
                break

            line = self._line_buffer + delta[idx:newline_idx]
            self._line_buffer = ""
            idx = newline_idx + 1

            opener_match = _FENCE_OPEN_RE.match(line)
            if opener_match:
                self._in_fence = True
                self._fence_ticks = len(opener_match.group(1))
                self._fence_tag = opener_match.group(2).lower()
                self._fence_opener = f"{line}\n"
                self._fence_lines = []
                self._fence_line_buffer = ""
                self._at_line_start = False
            else:
                events.append(TextDeltaEvent(delta=f"{line}\n"))
                self._at_line_start = True

        return _coalesce_events(events)

    def flush(self) -> list[ParsedStreamItem]:
        """Flush any buffered partial lines or unclosed fence at end of stream."""
        events: list[ParsedStreamItem] = []
        if self._in_fence:
            if _is_closing_fence(self._fence_line_buffer, self._fence_ticks):
                events.extend(self._finalize_fence(closing_line=self._fence_line_buffer))
            else:
                raw_block = (
                    self._fence_opener + "".join(self._fence_lines) + self._fence_line_buffer
                )
                self._reset_fence()
                if raw_block:
                    events.append(TextDeltaEvent(delta=raw_block))
        elif self._line_buffer:
            events.append(TextDeltaEvent(delta=self._line_buffer))
            self._line_buffer = ""
            self._at_line_start = False

        return _coalesce_events(events)

    def _finalize_fence(self, *, closing_line: str) -> list[ParsedStreamItem]:
        body = "".join(self._fence_lines)
        allow_list = self._fence_tag in ("openui", "canvasflow")
        parsed_components = _parse_component_block(body, allow_list=allow_list)
        raw_block = self._fence_opener + body + closing_line
        self._reset_fence()

        if parsed_components is not None:
            return list(parsed_components)
        return [TextDeltaEvent(delta=raw_block)]

    def _reset_fence(self) -> None:
        self._in_fence = False
        self._fence_ticks = 0
        self._fence_tag = ""
        self._fence_opener = ""
        self._fence_lines = []
        self._fence_line_buffer = ""
        self._at_line_start = True
