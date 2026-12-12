import { describe, expect, it, vi } from "vitest";
import {
  createWorkspaceSession,
  deleteWorkspaceSession,
  getWorkspaceSession,
  listWorkspaceSessions,
  updateWorkspaceSession,
} from "@/lib/sessions-api";

describe("sessions-api", () => {
  it("lists, creates, fetches, updates, and deletes workspace sessions with Bearer auth", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tenantId: "org_1",
            orgId: "org_1",
            userId: "user_1",
            backend: "sqlite",
            sessions: [
              {
                id: "sess_1",
                title: "Latency Analysis",
                workspaceId: "org_1",
                tenantId: "org_1",
                orgId: "org_1",
                userId: "user_1",
                selectedModel: null,
                requireStructuredUi: true,
                messageCount: 2,
                componentCount: 1,
                attachmentCount: 0,
                lastModel: "anthropic/claude-3.7-sonnet",
                createdAt: "2026-12-12T10:00:00Z",
                updatedAt: "2026-12-12T10:05:00Z",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "sess_2",
            title: "New Canvas",
            workspaceId: "org_1",
            tenantId: "org_1",
            orgId: "org_1",
            userId: "user_1",
            selectedModel: "google/gemini-2.0-flash-001",
            requireStructuredUi: true,
            messageCount: 0,
            componentCount: 0,
            attachmentCount: 0,
            lastModel: null,
            createdAt: "2026-12-12T10:10:00Z",
            updatedAt: "2026-12-12T10:10:00Z",
            attachments: [],
            turns: [],
            components: [],
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "sess_2",
            title: "New Canvas",
            workspaceId: "org_1",
            tenantId: "org_1",
            orgId: "org_1",
            userId: "user_1",
            selectedModel: "google/gemini-2.0-flash-001",
            requireStructuredUi: true,
            messageCount: 0,
            componentCount: 0,
            attachmentCount: 0,
            lastModel: null,
            createdAt: "2026-12-12T10:10:00Z",
            updatedAt: "2026-12-12T10:10:00Z",
            attachments: [],
            turns: [],
            components: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "sess_2",
            title: "Renamed Canvas",
            workspaceId: "org_1",
            tenantId: "org_1",
            orgId: "org_1",
            userId: "user_1",
            selectedModel: "google/gemini-2.0-flash-001",
            requireStructuredUi: true,
            messageCount: 0,
            componentCount: 0,
            attachmentCount: 0,
            lastModel: null,
            createdAt: "2026-12-12T10:10:00Z",
            updatedAt: "2026-12-12T10:12:00Z",
            attachments: [],
            turns: [],
            components: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "sess_2", deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const listed = await listWorkspaceSessions({
      workspaceId: "org_1",
      token: "jwt-1",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(listed.sessions).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://localhost:8000/api/sessions?limit=50&workspaceId=org_1",
    );

    const created = await createWorkspaceSession({
      title: "New Canvas",
      workspaceId: "org_1",
      selectedModel: "google/gemini-2.0-flash-001",
      token: "jwt-1",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(created.id).toBe("sess_2");

    const fetched = await getWorkspaceSession({
      sessionId: "sess_2",
      token: "jwt-1",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(fetched.title).toBe("New Canvas");

    const updated = await updateWorkspaceSession({
      sessionId: "sess_2",
      title: "Renamed Canvas",
      token: "jwt-1",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(updated.title).toBe("Renamed Canvas");

    const deleted = await deleteWorkspaceSession({
      sessionId: "sess_2",
      token: "jwt-1",
      apiUrl: "http://localhost:8000",
      fetchImpl: fetchMock,
    });
    expect(deleted).toEqual({ id: "sess_2", deleted: true });
  });

  it("throws ChatStreamError on API error responses", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ detail: "Workspace session not found" }), {
        status: 404,
      });
    });

    await expect(
      getWorkspaceSession({
        sessionId: "missing",
        apiUrl: "http://localhost:8000",
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow("Workspace session not found");
  });
});
