"use client";

import type {
  TableCellValue,
  TableColumn,
  TableComponent,
  TableRow,
} from "@canvasflow/schemas";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, X } from "lucide-react";
import { useMemo, useState } from "react";
import { ComponentFrame } from "./ComponentFrame";

type SortDirection = "asc" | "desc";

interface SortState {
  key: string;
  direction: SortDirection;
}

function compareCellValues(a: TableCellValue | undefined, b: TableCellValue | undefined): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") {
    return a - b;
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function renderCellContent(value: TableCellValue | undefined, column: TableColumn) {
  if (value === null || value === undefined || value === "") {
    return <span className="text-zinc-600">—</span>;
  }

  switch (column.type) {
    case "boolean":
      return value ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
          <Check className="h-3 w-3" />
          True
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-800/70 px-2 py-0.5 text-[11px] font-medium text-zinc-400">
          <X className="h-3 w-3" />
          False
        </span>
      );

    case "badge":
      return (
        <span className="inline-flex rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
          {String(value)}
        </span>
      );

    case "number":
      return (
        <span className="font-mono tabular-nums text-zinc-200">
          {typeof value === "number" ? value.toLocaleString() : String(value)}
        </span>
      );

    case "date":
      return <span className="font-mono text-xs text-zinc-300">{String(value)}</span>;

    default:
      return <span className="text-zinc-200">{String(value)}</span>;
  }
}

export interface TableRendererProps {
  component: TableComponent;
  isLive?: boolean;
}

export function TableRenderer({ component, isLive = false }: TableRendererProps) {
  const { columns, rows, caption } = component.props;
  const [sort, setSort] = useState<SortState | null>(null);

  const sortedRows: TableRow[] = useMemo(() => {
    if (!sort) {
      return rows;
    }
    const copy = [...rows];
    copy.sort((rowA, rowB) => {
      const cmp = compareCellValues(rowA[sort.key], rowB[sort.key]);
      return sort.direction === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [rows, sort]);

  function handleToggleSort(column: TableColumn) {
    if (!column.sortable) return;
    setSort((prev) => {
      if (!prev || prev.key !== column.key) {
        return { key: column.key, direction: "asc" };
      }
      if (prev.direction === "asc") {
        return { key: column.key, direction: "desc" };
      }
      return null;
    });
  }

  return (
    <ComponentFrame component={component} isLive={isLive}>
      <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950/60">
        <table
          data-testid={`table-element-${component.id}`}
          className="w-full border-collapse text-left text-xs"
        >
          {caption ? (
            <caption className="border-b border-zinc-800/80 px-3 py-2 text-left text-[11px] text-zinc-400">
              {caption}
            </caption>
          ) : null}
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/90 text-zinc-300">
              {columns.map((column) => {
                const isSorted = sort?.key === column.key;
                const alignRight = column.type === "number";
                return (
                  <th
                    key={column.key}
                    scope="col"
                    className={`px-3 py-2.5 font-semibold ${alignRight ? "text-right" : "text-left"}`}
                  >
                    {column.sortable ? (
                      <button
                        type="button"
                        onClick={() => handleToggleSort(column)}
                        className={`inline-flex items-center gap-1 rounded px-1 py-0.5 transition hover:bg-zinc-800 hover:text-zinc-100 ${
                          alignRight ? "flex-row-reverse" : ""
                        }`}
                      >
                        <span>{column.label}</span>
                        {isSorted ? (
                          sort.direction === "asc" ? (
                            <ArrowUp className="h-3 w-3 text-indigo-400" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-indigo-400" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3 w-3 text-zinc-500" />
                        )}
                      </button>
                    ) : (
                      <span>{column.label}</span>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/70">
            {sortedRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-3 py-6 text-center text-xs text-zinc-500"
                >
                  No rows available.
                </td>
              </tr>
            ) : (
              sortedRows.map((row, rowIndex) => (
                <tr
                  key={rowIndex}
                  className="transition hover:bg-zinc-900/60"
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={`px-3 py-2.5 ${column.type === "number" ? "text-right" : "text-left"}`}
                    >
                      {renderCellContent(row[column.key], column)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </ComponentFrame>
  );
}
