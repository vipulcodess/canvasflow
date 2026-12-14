import type { TableCellValue, TableColumn, TableRow } from "@canvasflow/schemas";

export function escapeCsvField(value: TableCellValue | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }

  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function serializeTableToCsv(
  columns: TableColumn[],
  rows: TableRow[],
): string {
  const header = columns.map((column) => escapeCsvField(column.label)).join(",");
  const lines = rows.map((row) =>
    columns.map((column) => escapeCsvField(row[column.key])).join(","),
  );
  return [header, ...lines].join("\n");
}

export function buildCsvFilename(title: string, fallbackId = "table"): string {
  const slug = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const safeBase =
    slug ||
    fallbackId
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
    "table";
  return `${safeBase}.csv`;
}

export function downloadCsvFile(filename: string, csvContent: string): boolean {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.style.display = "none";

  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    document.body.removeChild(anchor);
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
  return true;
}
