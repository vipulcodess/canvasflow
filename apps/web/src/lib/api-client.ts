export function buildAuthHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function parseApiErrorDetail(
  response: Response,
  fallbackPrefix = "Request",
): Promise<string> {
  try {
    const text = await response.text();
    if (!text) {
      return `${fallbackPrefix} failed with status ${response.status}`;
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
    return `${fallbackPrefix} failed with status ${response.status}`;
  }
}
