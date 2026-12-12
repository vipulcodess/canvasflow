import type { TelemetryPayload, UIComponent } from "@canvasflow/schemas";
import { buildAuthHeaders, parseApiErrorDetail } from "./api-client";
import { ChatStreamError, getApiBaseUrl, type ChatMessageRole } from "./chat-stream";

export interface SessionAttachment {
  id: string;
  key?: string | null;
  filename: string;
  extension: string;
  sizeBytes: number;
  downloadUrl?: string | null;
  preview?: string | null;
}

export interface SessionTurnRecord {
  id: string;
  role: ChatMessageRole;
  content: string;
  componentIds: string[];
  error?: string | null;
  telemetry?: TelemetryPayload | null;
  createdAt?: string | null;
}

export interface WorkspaceSessionSummary {
  id: string;
  title: string;
  workspaceId: string;
  tenantId: string;
  orgId?: string | null;
  userId: string;
  selectedModel?: string | null;
  requireStructuredUi: boolean;
  messageCount: number;
  componentCount: number;
  attachmentCount: number;
  lastModel?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceSessionDetail extends WorkspaceSessionSummary {
  attachments: SessionAttachment[];
  turns: SessionTurnRecord[];
  components: UIComponent[];
}

export interface SessionListResponse {
  tenantId: string;
  orgId?: string | null;
  userId: string;
  backend: string;
  sessions: WorkspaceSessionSummary[];
}

export interface DeleteSessionResponse {
  id: string;
  deleted: boolean;
}

export interface SessionRequestOptions {
  token?: string | null;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function listWorkspaceSessions({
  workspaceId,
  limit = 50,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: SessionRequestOptions & {
  workspaceId?: string | null;
  limit?: number;
}): Promise<SessionListResponse> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const params = new URLSearchParams({ limit: String(limit) });
  if (workspaceId && workspaceId.trim()) {
    params.set("workspaceId", workspaceId.trim());
  }

  const response = await fetchImpl(`${normalizedBaseUrl}/api/sessions?${params.toString()}`, {
    method: "GET",
    headers: buildAuthHeaders(token),
  });

  if (!response.ok) {
    const detail = await parseApiErrorDetail(response, "Session request");
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as SessionListResponse;
}

export async function createWorkspaceSession({
  title,
  workspaceId,
  selectedModel,
  requireStructuredUi = true,
  attachments = [],
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: SessionRequestOptions & {
  title?: string | null;
  workspaceId?: string | null;
  selectedModel?: string | null;
  requireStructuredUi?: boolean;
  attachments?: SessionAttachment[];
}): Promise<WorkspaceSessionDetail> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const response = await fetchImpl(`${normalizedBaseUrl}/api/sessions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(token),
    },
    body: JSON.stringify({
      title: title ?? null,
      workspaceId: workspaceId ?? null,
      selectedModel: selectedModel ?? null,
      requireStructuredUi,
      attachments,
    }),
  });

  if (!response.ok) {
    const detail = await parseApiErrorDetail(response, "Session request");
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as WorkspaceSessionDetail;
}

export async function getWorkspaceSession({
  sessionId,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: SessionRequestOptions & {
  sessionId: string;
}): Promise<WorkspaceSessionDetail> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const response = await fetchImpl(
    `${normalizedBaseUrl}/api/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "GET",
      headers: buildAuthHeaders(token),
    },
  );

  if (!response.ok) {
    const detail = await parseApiErrorDetail(response, "Session request");
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as WorkspaceSessionDetail;
}

export async function updateWorkspaceSession({
  sessionId,
  title,
  selectedModel,
  requireStructuredUi,
  attachments,
  turns,
  components,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: SessionRequestOptions & {
  sessionId: string;
  title?: string | null;
  selectedModel?: string | null;
  requireStructuredUi?: boolean;
  attachments?: SessionAttachment[];
  turns?: SessionTurnRecord[];
  components?: UIComponent[];
}): Promise<WorkspaceSessionDetail> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const payload: Record<string, unknown> = {};
  if (title !== undefined) payload.title = title;
  if (selectedModel !== undefined) payload.selectedModel = selectedModel;
  if (requireStructuredUi !== undefined) payload.requireStructuredUi = requireStructuredUi;
  if (attachments !== undefined) payload.attachments = attachments;
  if (turns !== undefined) payload.turns = turns;
  if (components !== undefined) payload.components = components;

  const response = await fetchImpl(
    `${normalizedBaseUrl}/api/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...buildAuthHeaders(token),
      },
      body: JSON.stringify(payload),
    },
  );

  if (!response.ok) {
    const detail = await parseApiErrorDetail(response, "Session request");
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as WorkspaceSessionDetail;
}

export async function deleteWorkspaceSession({
  sessionId,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: SessionRequestOptions & {
  sessionId: string;
}): Promise<DeleteSessionResponse> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const response = await fetchImpl(
    `${normalizedBaseUrl}/api/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "DELETE",
      headers: buildAuthHeaders(token),
    },
  );

  if (!response.ok) {
    const detail = await parseApiErrorDetail(response, "Session request");
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as DeleteSessionResponse;
}
