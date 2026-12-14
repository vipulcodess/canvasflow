import { afterEach, describe, expect, it, vi } from "vitest";
import type { TableColumn, TableRow } from "@canvasflow/schemas";
import {
  buildCsvFilename,
  downloadCsvFile,
  escapeCsvField,
  serializeTableToCsv,
} from "@/lib/table-csv";

describe("table-csv utilities", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("escapes CSV fields according to RFC 4180", () => {
    expect(escapeCsvField(null)).toBe("");
    expect(escapeCsvField(undefined)).toBe("");
    expect(escapeCsvField(true)).toBe("true");
    expect(escapeCsvField(false)).toBe("false");
    expect(escapeCsvField(1450)).toBe("1450");
    expect(escapeCsvField(Number.NaN)).toBe("");
    expect(escapeCsvField("plain")).toBe("plain");
    expect(escapeCsvField("hello, world")).toBe('"hello, world"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField("line1\nline2")).toBe('"line1\nline2"');
  });

  it("serializes columns and rows to CSV using column labels", () => {
    const columns: TableColumn[] = [
      { key: "model", label: "Model Name", type: "text" },
      { key: "latencyMs", label: "Latency (ms)", type: "number" },
      { key: "active", label: "Active", type: "boolean" },
    ];
    const rows: TableRow[] = [
      { model: 'Claude "3.7", Sonnet', latencyMs: 1240, active: true },
      { model: "Gemini Flash", latencyMs: null, active: false },
    ];

    expect(serializeTableToCsv(columns, rows)).toBe(
      [
        "Model Name,Latency (ms),Active",
        '"Claude ""3.7"", Sonnet",1240,true',
        "Gemini Flash,,false",
      ].join("\n"),
    );
  });

  it("builds safe lowercase CSV filenames from title or fallback id", () => {
    expect(buildCsvFilename("Model Routing Matrix", "cmp_1")).toBe(
      "model-routing-matrix.csv",
    );
    expect(buildCsvFilename("   !!!   ", "cmp_table_9")).toBe("cmp_table_9.csv");
    expect(buildCsvFilename("", "")).toBe("table.csv");
  });

  it("triggers a Blob anchor download and revokes object URL", () => {
    const createObjectURL = vi.fn(() => "blob:mock-csv-url");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectURL,
    });

    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    const ok = downloadCsvFile("matrix.csv", "a,b\n1,2");

    expect(ok).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-csv-url");
  });
});
