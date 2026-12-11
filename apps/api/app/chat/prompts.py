"""Generative UI system prompt helpers for CanvasFlow chat streaming."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from app.ai.openrouter import ChatMessage


@dataclass(frozen=True)
class WorkspaceAttachmentContext:
    """Decoded text context from an attached workspace R2 file."""

    filename: str
    content: str
    key: str | None = None

CANVASFLOW_OPENUI_SYSTEM_PROMPT = """\
You are CanvasFlow, a Generative UI AI engineering and research copilot.
Write concise explanatory prose in Markdown, and whenever structured visual output \
is helpful (metrics, comparisons, datasets, architecture, or code), emit a fenced \
```openui block containing a single valid JSON object matching one of these schemas:

1. Chart:
{"id":"cmp_1","type":"chart","title":"Title","props":{"chartType":"bar","xKey":"label",
"series":[{"key":"val","label":"Value"}],"data":[{"label":"A","val":10}]}}
2. Table:
{"id":"cmp_2","type":"table","title":"Title","props":{"columns":[{"key":"name","label":"Name",
"type":"text"}],"rows":[{"name":"Item"}]}}
3. Card:
{"id":"cmp_3","type":"card","title":"Title","props":{"subtitle":"Summary","body":"Details",
"variant":"highlight","metrics":[{"label":"Latency","value":"120 ms","trend":"down"}]}}
4. Diagram (Mermaid):
{"id":"cmp_4","type":"diagram","title":"Title","props":{"format":"mermaid","direction":"LR",
"code":"flowchart LR\\n  A[Client] --> B[API]"}}
5. CodeBlock:
{"id":"cmp_5","type":"code","title":"Title","props":{"language":"python","filename":"main.py",
"code":"print('hello')"}}

Rules:
- Put only valid JSON inside ```openui blocks (no trailing commas or comments).
- Keep narrative text outside ```openui blocks so it can stream immediately."""


def build_chat_messages(
    messages: Sequence[ChatMessage],
    *,
    require_structured_ui: bool = False,
    attachments: Sequence[WorkspaceAttachmentContext] = (),
) -> list[ChatMessage]:
    """Ensure the CanvasFlow OpenUI system instruction and attachment context are present."""
    has_openui_instruction = any(
        msg.role == "system" and "openui" in msg.content.lower() for msg in messages
    )
    prepared = [ChatMessage(role=msg.role, content=msg.content) for msg in messages]
    if not has_openui_instruction:
        prepared.insert(0, ChatMessage(role="system", content=CANVASFLOW_OPENUI_SYSTEM_PROMPT))

    if attachments:
        sections = [
            f"### Attachment: {item.filename}\n```\n{item.content}\n```"
            for item in attachments
        ]
        prepared.append(
            ChatMessage(
                role="system",
                content=(
                    "Workspace context files attached by the user:\n\n"
                    + "\n\n".join(sections)
                ),
            )
        )

    if require_structured_ui:
        prepared.append(
            ChatMessage(
                role="system",
                content=(
                    "The user explicitly requested structured UI output. "
                    "Include at least one valid ```openui component block in your response."
                ),
            )
        )
    return prepared
