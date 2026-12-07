"""Shared OpenUI component schema definitions for CanvasFlow.

Mirrors the TypeScript types in `packages/schemas/src/components.ts`.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    TypeAdapter,
    field_validator,
)
from pydantic.alias_generators import to_camel

OPENUI_COMPONENT_TYPES: tuple[str, ...] = ("chart", "table", "card", "diagram", "code")

UIComponentType = Literal["chart", "table", "card", "diagram", "code"]
ChartType = Literal["line", "bar", "area", "pie", "scatter"]
TableColumnType = Literal["text", "number", "boolean", "date", "badge"]
CardVariant = Literal["default", "highlight", "warning", "success"]
CardTrend = Literal["up", "down", "neutral"]
DiagramFormat = Literal["mermaid"]
DiagramDirection = Literal["TB", "TD", "BT", "RL", "LR"]

ScalarValue = bool | int | float | str | None
ChartDatum = dict[str, ScalarValue]
TableRow = dict[str, ScalarValue]


def _reject_bool(value: Any) -> Any:
    if isinstance(value, bool):
        raise ValueError("boolean is not valid for numeric field")
    return value


PositiveLineNumber = Annotated[int, BeforeValidator(_reject_bool), Field(ge=1)]


class SchemaBaseModel(BaseModel):
    """Base Pydantic model configured for camelCase JSON interoperability."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        serialize_by_alias=True,
        extra="forbid",
    )


class ChartSeries(SchemaBaseModel):
    """Single plotted data series within a Chart component."""

    key: str = Field(min_length=1)
    label: str = Field(min_length=1)
    color: str | None = None


class ChartProps(SchemaBaseModel):
    """Props for rendering an OpenUI Chart component."""

    chart_type: ChartType
    x_key: str = Field(min_length=1)
    series: list[ChartSeries] = Field(min_length=1)
    data: list[ChartDatum]
    x_label: str | None = None
    y_label: str | None = None
    show_legend: bool = True
    stacked: bool = False


class ChartComponent(SchemaBaseModel):
    """OpenUI Chart component envelope."""

    id: str = Field(min_length=1)
    type: Literal["chart"] = "chart"
    title: str = Field(min_length=1)
    description: str | None = None
    props: ChartProps


class TableColumn(SchemaBaseModel):
    """Column definition for an OpenUI Table component."""

    key: str = Field(min_length=1)
    label: str = Field(min_length=1)
    type: TableColumnType = "text"
    sortable: bool = True
    editable: bool = True


class TableProps(SchemaBaseModel):
    """Props for rendering an interactive OpenUI Table component."""

    columns: list[TableColumn] = Field(min_length=1)
    rows: list[TableRow]
    editable: bool = True
    exportable: bool = True
    caption: str | None = None


class TableComponent(SchemaBaseModel):
    """OpenUI Table component envelope."""

    id: str = Field(min_length=1)
    type: Literal["table"] = "table"
    title: str = Field(min_length=1)
    description: str | None = None
    props: TableProps


class CardMetric(SchemaBaseModel):
    """Key-value KPI metric displayed inside a Card component."""

    label: str = Field(min_length=1)
    value: str = Field(min_length=1)
    delta: str | None = None
    trend: CardTrend | None = None


class CardAction(SchemaBaseModel):
    """Optional interactive link or action trigger on a Card component."""

    label: str = Field(min_length=1)
    href: str | None = None
    action_id: str | None = None


class CardProps(SchemaBaseModel):
    """Props for rendering an OpenUI Card component."""

    subtitle: str | None = None
    body: str | None = None
    variant: CardVariant = "default"
    badge: str | None = None
    metrics: list[CardMetric] = Field(default_factory=list)
    tags: list[Annotated[str, Field(min_length=1)]] = Field(default_factory=list)
    actions: list[CardAction] = Field(default_factory=list)


class CardComponent(SchemaBaseModel):
    """OpenUI Card component envelope."""

    id: str = Field(min_length=1)
    type: Literal["card"] = "card"
    title: str = Field(min_length=1)
    description: str | None = None
    props: CardProps


class DiagramProps(SchemaBaseModel):
    """Props for rendering an OpenUI Diagram component."""

    format: DiagramFormat = "mermaid"
    code: str = Field(min_length=1)
    caption: str | None = None
    direction: DiagramDirection | None = None

    @field_validator("code")
    @classmethod
    def _validate_non_whitespace_code(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("diagram code must contain non-whitespace content")
        return value


class DiagramComponent(SchemaBaseModel):
    """OpenUI Diagram component envelope."""

    id: str = Field(min_length=1)
    type: Literal["diagram"] = "diagram"
    title: str = Field(min_length=1)
    description: str | None = None
    props: DiagramProps


class CodeBlockProps(SchemaBaseModel):
    """Props for rendering an OpenUI CodeBlock component."""

    language: str = Field(min_length=1)
    code: str
    filename: str | None = None
    highlight_lines: list[PositiveLineNumber] = Field(default_factory=list)
    show_line_numbers: bool = True
    executable: bool = False


class CodeBlockComponent(SchemaBaseModel):
    """OpenUI CodeBlock component envelope."""

    id: str = Field(min_length=1)
    type: Literal["code"] = "code"
    title: str = Field(min_length=1)
    description: str | None = None
    props: CodeBlockProps


UIComponent = Annotated[
    ChartComponent | TableComponent | CardComponent | DiagramComponent | CodeBlockComponent,
    Field(discriminator="type"),
]

UIComponentEvent = UIComponent

ui_component_adapter: TypeAdapter[UIComponent] = TypeAdapter(UIComponent)


def parse_ui_component(data: Any) -> UIComponent:
    """Validate and parse any OpenUI component payload into its concrete model."""
    return ui_component_adapter.validate_python(data)
