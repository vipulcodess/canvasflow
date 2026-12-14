"use client";

import type {
  TableCellValue,
  TableColumn,
  TableComponent,
  TableRow,
} from "@canvasflow/schemas";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Download,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildCsvFilename,
  downloadCsvFile,
  serializeTableToCsv,
} from "@/lib/table-csv";
import { ComponentFrame } from "./ComponentFrame";

type SortDirection = "asc" | "desc";

interface SortState {
  key: string;
  direction: SortDirection;
}

interface EditingCell {
  rowIndex: number;
  colKey: string;
}

interface IndexedRow {
  row: TableRow;
  originalIndex: number;
}

export interface TableCsvExportPayload {
  filename: string;
  csv: string;
  component: TableComponent;
}

export interface TableRendererProps {
  component: TableComponent;
  isLive?: boolean;
  onComponentChange?: (updatedComponent: TableComponent) => void;
  onExportCsv?: (payload: TableCsvExportPayload) => void;
}

function cloneRows(rows: TableRow[]): TableRow[] {
  return rows.map((row) => ({ ...row }));
}

function areRowsEqual(a: TableRow[], b: TableRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const rowA = a[i];
    const rowB = b[i];
    const keysA = Object.keys(rowA);
    const keysB = Object.keys(rowB);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(rowB, key)) return false;
      if (rowA[key] !== rowB[key]) return false;
    }
  }
  return true;
}

function compareCellValues(
  a: TableCellValue | undefined,
  b: TableCellValue | undefined,
): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") {
    return a - b;
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  return String(a).localeCompare(String(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function formatDraftValue(value: TableCellValue | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function parseEditedCellValue(
  rawValue: string,
  column: TableColumn,
  previousValue: TableCellValue | undefined,
): { valid: true; value: TableCellValue } | { valid: false } {
  if (column.type === "number") {
    const trimmed = rawValue.trim();
    if (trimmed === "") {
      return { valid: true, value: null };
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { valid: false };
    }
    return { valid: true, value: parsed };
  }

  if (rawValue === "" && (previousValue === null || previousValue === undefined)) {
    return { valid: true, value: null };
  }
  return { valid: true, value: rawValue };
}

function createEmptyRow(columns: TableColumn[]): TableRow {
  const row: TableRow = {};
  for (const column of columns) {
    row[column.key] = column.type === "boolean" ? false : null;
  }
  return row;
}

function renderCellContent(
  value: TableCellValue | undefined,
  column: TableColumn,
) {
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
      return (
        <span className="font-mono text-xs text-zinc-300">{String(value)}</span>
      );

    default:
      return <span className="text-zinc-200">{String(value)}</span>;
  }
}

export function TableRenderer({
  component,
  isLive = false,
  onComponentChange,
  onExportCsv,
}: TableRendererProps) {
  const { columns, caption } = component.props;
  const isTableEditable = component.props.editable !== false;
  const isTableExportable = component.props.exportable !== false;
  const hasAnyEditableColumn =
    isTableEditable && columns.some((column) => column.editable !== false);

  const [sort, setSort] = useState<SortState | null>(null);
  const [localRows, setLocalRows] = useState<TableRow[]>(() =>
    cloneRows(component.props.rows),
  );
  const [baselineRows] = useState<TableRow[]>(() =>
    cloneRows(component.props.rows),
  );
  const [editingCell, setEditingCell] = useState<EditingCell | null>(null);
  const [draftValue, setDraftValue] = useState("");
  const [exportedFeedback, setExportedFeedback] = useState(false);

  const cancellingRef = useRef(false);
  const exportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (exportTimerRef.current) {
        clearTimeout(exportTimerRef.current);
      }
    };
  }, []);

  const activeRows = onComponentChange ? component.props.rows : localRows;
  const isDirty = useMemo(
    () => !areRowsEqual(activeRows, baselineRows),
    [activeRows, baselineRows],
  );

  const effectiveComponent = useMemo<TableComponent>(() => {
    if (activeRows === component.props.rows) {
      return component;
    }
    return {
      ...component,
      props: {
        ...component.props,
        rows: activeRows,
      },
    };
  }, [activeRows, component]);

  const sortedEntries = useMemo<IndexedRow[]>(() => {
    const indexed = activeRows.map((row, originalIndex) => ({
      row,
      originalIndex,
    }));
    if (!sort) {
      return indexed;
    }
    const copy = [...indexed];
    copy.sort((entryA, entryB) => {
      const cmp = compareCellValues(
        entryA.row[sort.key],
        entryB.row[sort.key],
      );
      return sort.direction === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [activeRows, sort]);

  function commitRows(nextRows: TableRow[]) {
    if (onComponentChange) {
      onComponentChange({
        ...component,
        props: {
          ...component.props,
          rows: nextRows,
        },
      });
    } else {
      setLocalRows(nextRows);
    }
  }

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

  function isColumnEditable(column: TableColumn): boolean {
    return isTableEditable && column.editable !== false;
  }

  function startEditing(
    originalIndex: number,
    column: TableColumn,
    currentValue: TableCellValue | undefined,
  ) {
    if (!isColumnEditable(column)) return;
    cancellingRef.current = false;
    setEditingCell({ rowIndex: originalIndex, colKey: column.key });
    setDraftValue(formatDraftValue(currentValue));
  }

  function cancelEditing() {
    cancellingRef.current = true;
    setEditingCell(null);
    setDraftValue("");
  }

  function commitCellEdit(originalIndex: number, column: TableColumn) {
    if (cancellingRef.current) {
      cancellingRef.current = false;
      return;
    }
    if (
      !editingCell ||
      editingCell.rowIndex !== originalIndex ||
      editingCell.colKey !== column.key
    ) {
      return;
    }

    const currentRow = activeRows[originalIndex];
    if (!currentRow) {
      setEditingCell(null);
      return;
    }

    const previousValue = currentRow[column.key];
    const parsed = parseEditedCellValue(draftValue, column, previousValue);
    setEditingCell(null);
    setDraftValue("");

    if (!parsed.valid || parsed.value === previousValue) {
      return;
    }

    const nextRows = activeRows.map((row, idx) =>
      idx === originalIndex ? { ...row, [column.key]: parsed.value } : row,
    );
    commitRows(nextRows);
  }

  function handleToggleBooleanCell(originalIndex: number, column: TableColumn) {
    if (!isColumnEditable(column)) return;
    const currentRow = activeRows[originalIndex];
    if (!currentRow) return;
    const nextValue = !Boolean(currentRow[column.key]);
    const nextRows = activeRows.map((row, idx) =>
      idx === originalIndex ? { ...row, [column.key]: nextValue } : row,
    );
    commitRows(nextRows);
  }

  function handleAddRow() {
    if (!hasAnyEditableColumn) return;
    const nextRows = [...activeRows, createEmptyRow(columns)];
    commitRows(nextRows);
  }

  function handleDeleteRow(originalIndex: number) {
    if (!hasAnyEditableColumn) return;
    if (editingCell?.rowIndex === originalIndex) {
      setEditingCell(null);
      setDraftValue("");
    }
    const nextRows = activeRows.filter((_, idx) => idx !== originalIndex);
    commitRows(nextRows);
  }

  function handleResetEdits() {
    if (!hasAnyEditableColumn || !isDirty) return;
    setEditingCell(null);
    setDraftValue("");
    commitRows(cloneRows(baselineRows));
  }

  function handleExportCsv() {
    if (!isTableExportable) return;
    const visibleRows = sortedEntries.map((entry) => entry.row);
    const csv = serializeTableToCsv(columns, visibleRows);
    const filename = buildCsvFilename(component.title, component.id);

    onExportCsv?.({
      filename,
      csv,
      component: effectiveComponent,
    });
    downloadCsvFile(filename, csv);

    setExportedFeedback(true);
    if (exportTimerRef.current) {
      clearTimeout(exportTimerRef.current);
    }
    exportTimerRef.current = setTimeout(() => {
      setExportedFeedback(false);
    }, 1600);
  }

  return (
    <ComponentFrame
      component={effectiveComponent}
      isLive={isLive}
      headerActions={
        isTableExportable ? (
          <button
            type="button"
            data-testid={`export-csv-${component.id}`}
            onClick={handleExportCsv}
            title="Export table rows as CSV"
            className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:border-emerald-500/40 hover:text-emerald-200"
          >
            {exportedFeedback ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                Exported
              </>
            ) : (
              <>
                <Download className="h-3 w-3" />
                Export CSV
              </>
            )}
          </button>
        ) : undefined
      }
    >
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-zinc-400">
              {activeRows.length} {activeRows.length === 1 ? "row" : "rows"} ·{" "}
              {columns.length}{" "}
              {columns.length === 1 ? "column" : "columns"}
            </span>
            {!isTableEditable ? (
              <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[10px] text-zinc-500">
                Read-only
              </span>
            ) : isDirty ? (
              <span
                data-testid={`table-edited-badge-${component.id}`}
                className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300"
              >
                <Pencil className="h-2.5 w-2.5" />
                Edited
              </span>
            ) : hasAnyEditableColumn ? (
              <span className="inline-flex items-center gap-1 text-zinc-500">
                <Pencil className="h-3 w-3" />
                Click any cell to edit
              </span>
            ) : null}
          </div>

          {hasAnyEditableColumn ? (
            <div className="flex items-center gap-1.5">
              {isDirty ? (
                <button
                  type="button"
                  onClick={handleResetEdits}
                  aria-label="Reset table edits"
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset
                </button>
              ) : null}
              <button
                type="button"
                onClick={handleAddRow}
                aria-label="Add row"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/80 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-indigo-500/40 hover:text-indigo-200"
              >
                <Plus className="h-3 w-3" />
                Add row
              </button>
            </div>
          ) : null}
        </div>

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
                {hasAnyEditableColumn ? (
                  <th scope="col" className="w-10 px-2 py-2.5 text-right">
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {sortedEntries.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length + (hasAnyEditableColumn ? 1 : 0)}
                    className="px-3 py-6 text-center text-xs text-zinc-500"
                  >
                    No rows available.
                  </td>
                </tr>
              ) : (
                sortedEntries.map(({ row, originalIndex }) => (
                  <tr
                    key={originalIndex}
                    className="transition hover:bg-zinc-900/60"
                  >
                    {columns.map((column, colIndex) => {
                      const alignRight = column.type === "number";
                      const cellValue = row[column.key];
                      const editable = isColumnEditable(column);
                      const isEditing =
                        editingCell?.rowIndex === originalIndex &&
                        editingCell?.colKey === column.key;

                      return (
                        <td
                          key={column.key}
                          data-testid={`table-cell-${component.id}-${originalIndex}-${column.key}`}
                          className={`px-3 py-2 ${alignRight ? "text-right" : "text-left"}`}
                        >
                          {isEditing ? (
                            <input
                              type={column.type === "number" ? "number" : "text"}
                              step={column.type === "number" ? "any" : undefined}
                              autoFocus
                              value={draftValue}
                              aria-label={`Edit ${column.label} row ${originalIndex + 1}`}
                              onChange={(e) => setDraftValue(e.target.value)}
                              onBlur={() => commitCellEdit(originalIndex, column)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitCellEdit(originalIndex, column);
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  cancelEditing();
                                }
                              }}
                              className={`w-full min-w-[72px] rounded-md border border-indigo-500/70 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 focus:outline-none focus:ring-1 focus:ring-indigo-500 ${
                                alignRight ? "text-right font-mono" : "text-left"
                              }`}
                            />
                          ) : editable ? (
                            column.type === "boolean" ? (
                              <button
                                type="button"
                                onClick={() =>
                                  handleToggleBooleanCell(originalIndex, column)
                                }
                                aria-pressed={Boolean(cellValue)}
                                aria-label={`Toggle row ${originalIndex + 1} column ${colIndex + 1}`}
                                title={`Toggle ${column.label}`}
                                className="inline-flex min-h-[24px] items-center rounded px-1 py-0.5 transition hover:bg-zinc-800/80 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                              >
                                {renderCellContent(cellValue, column)}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  startEditing(originalIndex, column, cellValue)
                                }
                                aria-label={`Edit row ${originalIndex + 1} column ${colIndex + 1}`}
                                title={`Edit ${column.label}`}
                                className={`inline-flex min-h-[24px] w-full items-center rounded px-1 py-0.5 transition hover:bg-zinc-800/80 focus:outline-none focus:ring-1 focus:ring-indigo-500 ${
                                  alignRight ? "justify-end" : "justify-start"
                                }`}
                              >
                                {renderCellContent(cellValue, column)}
                              </button>
                            )
                          ) : (
                            renderCellContent(cellValue, column)
                          )}
                        </td>
                      );
                    })}
                    {hasAnyEditableColumn ? (
                      <td className="px-2 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(originalIndex)}
                          aria-label={`Delete row ${originalIndex + 1}`}
                          title="Delete row"
                          className="inline-flex items-center rounded p-1 text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </ComponentFrame>
  );
}
