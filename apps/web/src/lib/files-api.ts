import { ChatStreamError, getApiBaseUrl } from "./chat-stream";

export const ALLOWED_CONTEXT_EXTENSIONS = [
  ".csv",
  ".json",
  ".md",
  ".markdown",
] as const;

export const MAX_CONTEXT_FILE_BYTES = 5 * 1024 * 1024;

export interface UploadedWorkspaceFile {
  fileId: string;
  key: string;
  filename: string;
  extension: string;
  contentType: string;
  sizeBytes: number;
  workspaceId: string;
  etag?: string | null;
  downloadUrl: string;
  expiresIn: number;
  uploadedAt: string;
  preview?: string | null;
}

export interface PresignedUploadResponse {
  fileId: string;
  key: string;
  filename: string;
  extension: string;
  contentType: string;
  workspaceId: string;
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresIn: number;
  expiresAt: string;
}

export interface PresignedDownloadResponse {
  key: string;
  downloadUrl: string;
  expiresIn: number;
  expiresAt: string;
  sizeBytes?: number | null;
  contentType?: string | null;
}

export interface FileValidationResult {
  valid: boolean;
  extension?: string;
  error?: string;
}

export function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0) {
    return "";
  }
  return filename.slice(idx).toLowerCase();
}

export function validateContextFileSelection(
  file: Pick<File, "name" | "size">,
  maxBytes: number = MAX_CONTEXT_FILE_BYTES,
): FileValidationResult {
  const extension = getFileExtension(file.name.trim());
  if (
    !ALLOWED_CONTEXT_EXTENSIONS.includes(
      extension as (typeof ALLOWED_CONTEXT_EXTENSIONS)[number],
    )
  ) {
    return {
      valid: false,
      error: `Unsupported file type "${extension || "unknown"}". Attach a .csv, .json, or .md file.`,
    };
  }
  if (file.size <= 0) {
    return {
      valid: false,
      error: "Selected file is empty.",
    };
  }
  if (file.size > maxBytes) {
    return {
      valid: false,
      error: `File exceeds the ${formatBytes(maxBytes)} limit.`,
    };
  }
  return { valid: true, extension };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function parseErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) {
      return `File request failed with status ${response.status}`;
    }
    const parsed = JSON.parse(text) as { detail?: unknown; message?: unknown };
    if (typeof parsed.detail === "string" && parsed.detail.length > 0) {
      return parsed.detail;
    }
    if (typeof parsed.message === "string" && parsed.message.length > 0) {
      return parsed.message;
    }
    return text;
  } catch {
    return `File request failed with status ${response.status}`;
  }
}

function buildAuthHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export interface UploadWorkspaceFileOptions {
  file: File;
  workspaceId?: string | null;
  token?: string | null;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function uploadWorkspaceFile({
  file,
  workspaceId,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: UploadWorkspaceFileOptions): Promise<UploadedWorkspaceFile> {
  const formData = new FormData();
  formData.append("file", file);
  if (workspaceId && workspaceId.trim()) {
    formData.append("workspaceId", workspaceId.trim());
  }

  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const response = await fetchImpl(`${normalizedBaseUrl}/api/files/upload`, {
    method: "POST",
    headers: buildAuthHeaders(token),
    body: formData,
  });

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as UploadedWorkspaceFile;
}

export interface PresignWorkspaceUploadOptions {
  filename: string;
  contentType?: string | null;
  sizeBytes?: number;
  workspaceId?: string | null;
  expiresIn?: number;
  token?: string | null;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function presignWorkspaceUpload({
  filename,
  contentType,
  sizeBytes,
  workspaceId,
  expiresIn,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: PresignWorkspaceUploadOptions): Promise<PresignedUploadResponse> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const response = await fetchImpl(`${normalizedBaseUrl}/api/files/presign`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildAuthHeaders(token),
    },
    body: JSON.stringify({
      filename,
      contentType: contentType ?? null,
      sizeBytes: sizeBytes ?? null,
      workspaceId: workspaceId ?? null,
      expiresIn: expiresIn ?? null,
    }),
  });

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new ChatStreamError(detail, { status: response.status });
  }

  return (await response.json()) as PresignedUploadResponse;
}

export async function uploadFileViaPresignedUrl({
  file,
  workspaceId,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: UploadWorkspaceFileOptions): Promise<PresignedUploadResponse> {
  const presigned = await presignWorkspaceUpload({
    filename: file.name,
    contentType: file.type || null,
    sizeBytes: file.size,
    workspaceId,
    token,
    apiUrl,
    fetchImpl,
  });

  const putResponse = await fetchImpl(presigned.uploadUrl, {
    method: presigned.method,
    headers: presigned.headers,
    body: file,
  });

  if (!putResponse.ok) {
    throw new ChatStreamError(
      `Direct R2 presigned upload failed with status ${putResponse.status}`,
      { status: putResponse.status },
    );
  }

  return presigned;
}

export async function deleteWorkspaceFile({
  key,
  token,
  apiUrl = getApiBaseUrl(),
  fetchImpl = fetch,
}: {
  key: string;
  token?: string | null;
  apiUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const normalizedBaseUrl = apiUrl.replace(/\/+$/, "");
  const url = `${normalizedBaseUrl}/api/files?key=${encodeURIComponent(key)}`;
  const response = await fetchImpl(url, {
    method: "DELETE",
    headers: buildAuthHeaders(token),
  });

  if (!response.ok) {
    const detail = await parseErrorDetail(response);
    throw new ChatStreamError(detail, { status: response.status });
  }
}
