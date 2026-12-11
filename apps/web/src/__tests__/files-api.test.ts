import { describe, expect, it, vi } from "vitest";
import {
  deleteWorkspaceFile,
  formatBytes,
  presignWorkspaceUpload,
  uploadFileViaPresignedUrl,
  uploadWorkspaceFile,
  validateContextFileSelection,
} from "@/lib/files-api";

describe("files-api", () => {
  it("validates supported CSV, JSON, and Markdown context files", () => {
    expect(
      validateContextFileSelection({ name: "metrics.csv", size: 256 }),
    ).toEqual({ valid: true, extension: ".csv" });
    expect(
      validateContextFileSelection({ name: "schema.JSON", size: 128 }),
    ).toEqual({ valid: true, extension: ".json" });
    expect(
      validateContextFileSelection({ name: "notes.md", size: 512 }),
    ).toEqual({ valid: true, extension: ".md" });

    const invalidExt = validateContextFileSelection({
      name: "photo.png",
      size: 512,
    });
    expect(invalidExt.valid).toBe(false);
    expect(invalidExt.error).toContain("Unsupported file type");

    const empty = validateContextFileSelection({ name: "empty.csv", size: 0 });
    expect(empty.valid).toBe(false);
    expect(empty.error).toContain("empty");

    const oversized = validateContextFileSelection(
      { name: "huge.json", size: 2048 },
      1024,
    );
    expect(oversized.valid).toBe(false);
    expect(oversized.error).toContain("limit");
  });

  it("formats byte counts cleanly", () => {
    expect(formatBytes(450)).toBe("450 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
  });

  it("uploads multipart file and passes auth token + workspaceId", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          fileId: "abc123def456",
          key: "workspaces/org_1/ws_1/abc123def456-data.csv",
          filename: "data.csv",
          extension: ".csv",
          contentType: "text/csv",
          sizeBytes: 12,
          workspaceId: "ws_1",
          downloadUrl: "https://acct.r2.cloudflarestorage.com/bucket/key?X-Amz-Signature=sig",
          expiresIn: 900,
          uploadedAt: "2026-12-11T11:00:00Z",
          preview: "a,b\n1,2",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    });

    const file = new File(["a,b\n1,2\n"], "data.csv", { type: "text/csv" });
    const uploaded = await uploadWorkspaceFile({
      file,
      workspaceId: "ws_1",
      token: "jwt-token",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });

    expect(uploaded.key).toBe("workspaces/org_1/ws_1/abc123def456-data.csv");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/api/files/upload");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer jwt-token",
    );
    expect(init?.body).toBeInstanceOf(FormData);
  });

  it("requests presigned PUT URL, uploads directly, and deletes files", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: "111222333444",
            key: "workspaces/org_1/default/111222333444-notes.md",
            filename: "notes.md",
            extension: ".md",
            contentType: "text/markdown",
            workspaceId: "default",
            uploadUrl: "https://acct.r2.cloudflarestorage.com/canvasflow/key?X-Amz-Signature=123",
            method: "PUT",
            headers: { "Content-Type": "text/markdown" },
            expiresIn: 900,
            expiresAt: "2026-12-11T11:15:00Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ key: "workspaces/org_1/default/111222333444-notes.md", deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const file = new File(["# Notes"], "notes.md", { type: "text/markdown" });
    const presigned = await uploadFileViaPresignedUrl({
      file,
      token: "jwt-token",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(presigned.uploadUrl).toContain("X-Amz-Signature=123");
    expect(fetchMock.mock.calls[1][0]).toBe(presigned.uploadUrl);
    expect(fetchMock.mock.calls[1][1]?.method).toBe("PUT");

    await deleteWorkspaceFile({
      key: presigned.key,
      token: "jwt-token",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(fetchMock.mock.calls[2][0]).toBe(
      `http://localhost:8000/api/files?key=${encodeURIComponent(presigned.key)}`,
    );
  });

  it("throws ChatStreamError on presign error responses", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ detail: "Unsupported file type" }), {
        status: 415,
      });
    });

    await expect(
      presignWorkspaceUpload({
        filename: "image.png",
        apiUrl: "http://localhost:8000",
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow("Unsupported file type");
  });
});
