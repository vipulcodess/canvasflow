"use client";

import { useAuth } from "@clerk/nextjs";
import {
  OPENUI_COMPONENT_TYPES,
  type CardAction,
  type CardComponent,
  type StreamEvent,
  type TableComponent,
  type TelemetryPayload,
  type UIComponent,
  type UIComponentType,
} from "@canvasflow/schemas";
import {
  Activity,
  AlertCircle,
  ExternalLink,
  FileText,
  History,
  Paperclip,
  Play,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChatStreamError,
  streamChat,
  type ChatRequestMessage,
} from "@/lib/chat-stream";
import { DEMO_PRESETS, streamDemoChat } from "@/lib/demo-stream";
import {
  deleteWorkspaceFile,
  formatBytes,
  getFileExtension,
  uploadWorkspaceFile,
  validateContextFileSelection,
} from "@/lib/files-api";
import {
  createWorkspaceSession,
  deleteWorkspaceSession,
  getWorkspaceSession,
  listWorkspaceSessions,
  updateWorkspaceSession,
  type WorkspaceSessionDetail,
  type WorkspaceSessionSummary,
} from "@/lib/sessions-api";
import { GenerativeUIRenderer } from "./GenerativeUIRenderer";
import {
  TelemetryDrawer,
  formatUsdCost,
  type TelemetryTurnEntry,
} from "./TelemetryDrawer";

export interface ConversationTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  componentIds: string[];
  error?: string | null;
  telemetry?: TelemetryPayload | null;
  createdAt?: string | null;
}

export interface WorkspaceAttachment {
  id: string;
  key?: string;
  filename: string;
  extension: string;
  sizeBytes: number;
  downloadUrl?: string;
  preview?: string | null;
}

export type FileUploadFn = (params: {
  file: File;
  workspaceId?: string | null;
}) => Promise<WorkspaceAttachment>;

export type StreamTransportFn = (params: {
  prompt: string;
  history: ChatRequestMessage[];
  model: string | null;
  requireStructuredUi: boolean;
  hasAttachments?: boolean;
  attachmentKeys?: string[];
  workspaceId?: string | null;
  sessionId?: string | null;
  signal: AbortSignal;
  useDemo: boolean;
  onEvent: (event: StreamEvent) => void;
}) => Promise<void>;

export interface SessionTransport {
  listSessions: (params: { workspaceId?: string | null }) => Promise<WorkspaceSessionSummary[]>;
  createSession: (params: {
    title?: string | null;
    workspaceId?: string | null;
    selectedModel?: string | null;
    requireStructuredUi?: boolean;
    attachments?: WorkspaceAttachment[];
  }) => Promise<WorkspaceSessionDetail>;
  getSession: (params: { sessionId: string }) => Promise<WorkspaceSessionDetail>;
  updateSession: (params: {
    sessionId: string;
    title?: string | null;
    selectedModel?: string | null;
    requireStructuredUi?: boolean;
    attachments?: WorkspaceAttachment[];
    turns?: ConversationTurn[];
    components?: UIComponent[];
  }) => Promise<WorkspaceSessionDetail>;
  deleteSession: (params: { sessionId: string }) => Promise<void>;
}

export interface WorkspaceCanvasProps {
  clerkEnabled: boolean;
  workspaceId?: string | null;
  orgSlug?: string | null;
  streamTransport?: StreamTransportFn;
  onUploadFile?: FileUploadFn;
  sessionTransport?: SessionTransport;
}

const MODEL_OPTIONS = [
  { value: "", label: "Auto Router (Flash -> Sonnet)" },
  { value: "anthropic/claude-3.7-sonnet", label: "Claude 3.7 Sonnet" },
  { value: "google/gemini-2.0-flash-001", label: "Gemini 2.0 Flash" },
  { value: "deepseek/deepseek-r1", label: "DeepSeek R1" },
] as const;

type FilterType = "all" | UIComponentType;

interface WorkspaceCanvasInnerProps {
  clerkEnabled: boolean;
  workspaceId?: string | null;
  orgSlug?: string | null;
  getAuthToken?: () => Promise<string | null>;
  streamTransport?: StreamTransportFn;
  onUploadFile?: FileUploadFn;
  sessionTransport?: SessionTransport;
}

function deriveSessionTitle(prompt: string, maxLength = 60): string {
  const collapsed = prompt.trim().replace(/\s+/g, " ");
  if (!collapsed) return "Untitled Session";
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 3).trimEnd()}...`;
}

function toSummaryFromDetail(detail: WorkspaceSessionDetail): WorkspaceSessionSummary {
  return {
    id: detail.id,
    title: detail.title,
    workspaceId: detail.workspaceId,
    tenantId: detail.tenantId,
    orgId: detail.orgId,
    userId: detail.userId,
    selectedModel: detail.selectedModel,
    requireStructuredUi: detail.requireStructuredUi,
    messageCount: detail.messageCount,
    componentCount: detail.componentCount,
    attachmentCount: detail.attachmentCount,
    lastModel: detail.lastModel,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

export function WorkspaceCanvasInner({
  clerkEnabled,
  workspaceId,
  orgSlug,
  getAuthToken,
  streamTransport,
  onUploadFile,
  sessionTransport,
}: WorkspaceCanvasInnerProps) {
  const [prompt, setPrompt] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [requireStructuredUi, setRequireStructuredUi] = useState(true);
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [components, setComponents] = useState<UIComponent[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterType>("all");
  const [isStreaming, setIsStreaming] = useState(false);
  const [lastTelemetry, setLastTelemetry] = useState<TelemetryPayload | null>(null);
  const [selectedTelemetryTurnId, setSelectedTelemetryTurnId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<WorkspaceAttachment[]>([]);
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<WorkspaceSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [isLoadingSessions, setIsLoadingSessions] = useState(false);
  const [isSavingSession, setIsSavingSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const turnSeqRef = useRef(0);

  const defaultSessionTransport = useMemo<SessionTransport | null>(() => {
    if (!clerkEnabled) {
      return null;
    }
    return {
      listSessions: async ({ workspaceId: wsId }) => {
        const token = getAuthToken ? await getAuthToken() : null;
        const result = await listWorkspaceSessions({ workspaceId: wsId, token });
        return result.sessions;
      },
      createSession: async (params) => {
        const token = getAuthToken ? await getAuthToken() : null;
        return createWorkspaceSession({ ...params, token });
      },
      getSession: async ({ sessionId }) => {
        const token = getAuthToken ? await getAuthToken() : null;
        return getWorkspaceSession({ sessionId, token });
      },
      updateSession: async (params) => {
        const token = getAuthToken ? await getAuthToken() : null;
        return updateWorkspaceSession({ ...params, token });
      },
      deleteSession: async ({ sessionId }) => {
        const token = getAuthToken ? await getAuthToken() : null;
        await deleteWorkspaceSession({ sessionId, token });
      },
    };
  }, [clerkEnabled, getAuthToken]);

  const activeSessionTransport = sessionTransport ?? defaultSessionTransport;

  const applySessionDetail = useCallback((detail: WorkspaceSessionDetail) => {
    setActiveSessionId(detail.id);
    setSelectedModel(detail.selectedModel ?? "");
    setRequireStructuredUi(detail.requireStructuredUi);
    setAttachments(
      detail.attachments.map((att) => ({
        id: att.id,
        key: att.key ?? undefined,
        filename: att.filename,
        extension: att.extension,
        sizeBytes: att.sizeBytes,
        downloadUrl: att.downloadUrl ?? undefined,
        preview: att.preview ?? null,
      })),
    );
    const hydratedTurns: ConversationTurn[] = detail.turns.map((turn) => ({
      id: turn.id,
      role: turn.role === "user" ? "user" : "assistant",
      content: turn.content,
      componentIds: turn.componentIds,
      error: turn.error ?? null,
      telemetry: turn.telemetry ?? null,
      createdAt: turn.createdAt ?? null,
    }));
    setTurns(hydratedTurns);
    setComponents(detail.components);
    setActiveFilter("all");
    setActionNotice(null);
    setSelectedTelemetryTurnId(null);
    const lastTurnWithTelemetry = [...hydratedTurns]
      .reverse()
      .find((t) => t.telemetry != null);
    setLastTelemetry(lastTurnWithTelemetry?.telemetry ?? null);
  }, []);

  const resetLocalWorkspace = useCallback(() => {
    setActiveSessionId(null);
    setTurns([]);
    setComponents([]);
    setAttachments([]);
    setLastTelemetry(null);
    setSelectedTelemetryTurnId(null);
    setActionNotice(null);
    setActiveFilter("all");
  }, []);

  useEffect(() => {
    if (!activeSessionTransport) {
      return;
    }
    let cancelled = false;

    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      setIsLoadingSessions(true);
      setSessionError(null);
      try {
        const listed = await activeSessionTransport.listSessions({ workspaceId });
        if (cancelled) return;
        setSessions(listed);
        if (listed.length > 0) {
          const detail = await activeSessionTransport.getSession({
            sessionId: listed[0].id,
          });
          if (cancelled) return;
          applySessionDetail(detail);
        } else {
          resetLocalWorkspace();
        }
      } catch (err) {
        if (!cancelled) {
          setSessionError(
            err instanceof Error ? err.message : "Failed to load workspace sessions",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoadingSessions(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSessionTransport, applySessionDetail, resetLocalWorkspace, workspaceId]);

  const filteredComponents = useMemo(() => {
    if (activeFilter === "all") return components;
    return components.filter((item) => item.type === activeFilter);
  }, [activeFilter, components]);

  const componentCounts = useMemo(() => {
    const counts: Record<string, number> = { all: components.length };
    for (const type of OPENUI_COMPONENT_TYPES) {
      counts[type] = 0;
    }
    for (const item of components) {
      counts[item.type] = (counts[item.type] ?? 0) + 1;
    }
    return counts;
  }, [components]);

  const telemetryEntries = useMemo<TelemetryTurnEntry[]>(() => {
    const entries: TelemetryTurnEntry[] = [];
    let assistantIndex = 0;
    for (const turn of turns) {
      if (turn.role === "assistant") {
        assistantIndex += 1;
      }
      if (turn.telemetry) {
        entries.push({ turn, turnIndex: assistantIndex });
      }
    }
    return entries;
  }, [turns]);

  const activeTelemetryEntry = useMemo(
    () =>
      selectedTelemetryTurnId
        ? (telemetryEntries.find((entry) => entry.turn.id === selectedTelemetryTurnId) ??
          null)
        : null,
    [selectedTelemetryTurnId, telemetryEntries],
  );

  const stopStreaming = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
  }, []);

  const syncSessionAttachments = useCallback(
    async (sessionId: string, nextAttachments: WorkspaceAttachment[]) => {
      if (!activeSessionTransport) return;
      setIsSavingSession(true);
      try {
        const updated = await activeSessionTransport.updateSession({
          sessionId,
          attachments: nextAttachments,
        });
        setSessions((prev) =>
          prev.map((s) => (s.id === updated.id ? toSummaryFromDetail(updated) : s)),
        );
      } catch (err) {
        setSessionError(
          err instanceof Error ? err.message : "Failed to save session attachments",
        );
      } finally {
        setIsSavingSession(false);
      }
    },
    [activeSessionTransport],
  );

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (!activeSessionTransport || isStreaming) return;
      if (!sessionId) {
        resetLocalWorkspace();
        setSessionError(null);
        return;
      }
      setIsLoadingSessions(true);
      setSessionError(null);
      try {
        const detail = await activeSessionTransport.getSession({ sessionId });
        applySessionDetail(detail);
      } catch (err) {
        setSessionError(
          err instanceof Error ? err.message : "Failed to load selected session",
        );
      } finally {
        setIsLoadingSessions(false);
      }
    },
    [activeSessionTransport, applySessionDetail, isStreaming, resetLocalWorkspace],
  );

  const handleNewSession = useCallback(() => {
    if (isStreaming) return;
    resetLocalWorkspace();
    setSessionError(null);
  }, [isStreaming, resetLocalWorkspace]);

  const handleDeleteActiveSession = useCallback(async () => {
    if (!activeSessionTransport || !activeSessionId || isStreaming) return;
    setIsSavingSession(true);
    setSessionError(null);
    try {
      const deletedId = activeSessionId;
      await activeSessionTransport.deleteSession({ sessionId: deletedId });
      const remaining = sessions.filter((s) => s.id !== deletedId);
      setSessions(remaining);
      if (remaining.length > 0) {
        const nextDetail = await activeSessionTransport.getSession({
          sessionId: remaining[0].id,
        });
        applySessionDetail(nextDetail);
      } else {
        resetLocalWorkspace();
      }
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : "Failed to delete workspace session",
      );
    } finally {
      setIsSavingSession(false);
    }
  }, [
    activeSessionId,
    activeSessionTransport,
    applySessionDetail,
    isStreaming,
    resetLocalWorkspace,
    sessions,
  ]);

  const runPrompt = useCallback(
    async (rawPrompt: string, options?: { forceDemo?: boolean }) => {
      const trimmed = rawPrompt.trim();
      if (!trimmed || isStreaming) {
        return;
      }

      const useDemo = options?.forceDemo ?? !clerkEnabled;
      turnSeqRef.current += 1;
      const turnSeq = turnSeqRef.current;
      const userTurnId = `turn_user_${Date.now()}_${turnSeq}`;
      const assistantTurnId = `turn_assistant_${Date.now()}_${turnSeq}`;

      const history: ChatRequestMessage[] = [
        ...turns
          .filter((t) => t.content.trim().length > 0)
          .map((t) => ({ role: t.role, content: t.content })),
        { role: "user", content: trimmed },
      ];

      setTurns((prev) => [
        ...prev,
        { id: userTurnId, role: "user", content: trimmed, componentIds: [] },
        { id: assistantTurnId, role: "assistant", content: "", componentIds: [] },
      ]);
      setPrompt("");
      setActionNotice(null);
      setSessionError(null);
      setIsStreaming(true);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      let resolvedSessionId = activeSessionId;
      if (activeSessionTransport && !options?.forceDemo && !resolvedSessionId) {
        setIsSavingSession(true);
        try {
          const created = await activeSessionTransport.createSession({
            title: deriveSessionTitle(trimmed),
            workspaceId,
            selectedModel: selectedModel || null,
            requireStructuredUi,
            attachments,
          });
          resolvedSessionId = created.id;
          setActiveSessionId(created.id);
          setSessions((prev) => [
            toSummaryFromDetail(created),
            ...prev.filter((s) => s.id !== created.id),
          ]);
        } catch (err) {
          setSessionError(
            err instanceof Error ? err.message : "Failed to create workspace session",
          );
        } finally {
          setIsSavingSession(false);
        }
      }

      const handleEvent = (event: StreamEvent) => {
        switch (event.type) {
          case "text_delta":
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === assistantTurnId
                  ? { ...turn, content: turn.content + event.delta }
                  : turn,
              ),
            );
            break;

          case "component": {
            const incoming = event.component;
            setComponents((prev) => {
              const existingIdx = prev.findIndex((c) => c.id === incoming.id);
              if (existingIdx >= 0) {
                const updated = [...prev];
                updated[existingIdx] = incoming;
                return updated;
              }
              return [...prev, incoming];
            });
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === assistantTurnId &&
                !turn.componentIds.includes(incoming.id)
                  ? { ...turn, componentIds: [...turn.componentIds, incoming.id] }
                  : turn,
              ),
            );
            break;
          }

          case "telemetry":
            setLastTelemetry(event.telemetry);
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === assistantTurnId
                  ? { ...turn, telemetry: event.telemetry }
                  : turn,
              ),
            );
            break;

          case "error":
            setTurns((prev) =>
              prev.map((turn) =>
                turn.id === assistantTurnId
                  ? { ...turn, error: event.message }
                  : turn,
              ),
            );
            break;

          case "done":
            break;
        }
      };

      const attachmentKeys = attachments
        .map((item) => item.key)
        .filter((key): key is string => Boolean(key));
      const hasAttachments = attachments.length > 0;

      try {
        if (streamTransport) {
          await streamTransport({
            prompt: trimmed,
            history,
            model: selectedModel || null,
            requireStructuredUi,
            hasAttachments,
            attachmentKeys,
            workspaceId,
            sessionId: resolvedSessionId,
            signal: controller.signal,
            useDemo,
            onEvent: handleEvent,
          });
        } else if (useDemo) {
          await streamDemoChat({
            prompt: trimmed,
            signal: controller.signal,
            onEvent: handleEvent,
          });
        } else {
          const token = getAuthToken ? await getAuthToken() : null;
          await streamChat({
            token,
            signal: controller.signal,
            request: {
              messages: history,
              model: selectedModel || null,
              requireStructuredUi,
              hasAttachments,
              attachmentKeys,
              workspaceId: workspaceId ?? null,
              sessionId: resolvedSessionId,
            },
            onEvent: handleEvent,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const message =
          err instanceof ChatStreamError || err instanceof Error
            ? err.message
            : "Failed to stream response";
        setTurns((prev) =>
          prev.map((turn) =>
            turn.id === assistantTurnId ? { ...turn, error: message } : turn,
          ),
        );
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        setIsStreaming(false);
        if (activeSessionTransport && resolvedSessionId && !options?.forceDemo) {
          try {
            const refreshed = await activeSessionTransport.listSessions({ workspaceId });
            setSessions(refreshed);
          } catch {
            // Non-fatal; active canvas state remains intact.
          }
        }
      }
    },
    [
      activeSessionId,
      activeSessionTransport,
      attachments,
      clerkEnabled,
      getAuthToken,
      isStreaming,
      requireStructuredUi,
      selectedModel,
      streamTransport,
      turns,
      workspaceId,
    ],
  );

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }

    const validation = validateContextFileSelection(file);
    if (!validation.valid) {
      setAttachmentError(validation.error ?? "Invalid context file");
      return;
    }

    setAttachmentError(null);
    setIsUploadingFile(true);
    try {
      let nextAttachment: WorkspaceAttachment;
      if (onUploadFile) {
        nextAttachment = await onUploadFile({ file, workspaceId });
      } else if (clerkEnabled) {
        const token = getAuthToken ? await getAuthToken() : null;
        const uploaded = await uploadWorkspaceFile({
          file,
          workspaceId,
          token,
        });
        nextAttachment = {
          id: uploaded.fileId,
          key: uploaded.key,
          filename: uploaded.filename,
          extension: uploaded.extension,
          sizeBytes: uploaded.sizeBytes,
          downloadUrl: uploaded.downloadUrl,
          preview: uploaded.preview,
        };
      } else {
        const text = await file.text();
        const ext = validation.extension ?? getFileExtension(file.name);
        if (ext === ".json") {
          JSON.parse(text);
        }
        nextAttachment = {
          id: `local_${Date.now()}_${attachments.length}`,
          filename: file.name,
          extension: ext,
          sizeBytes: file.size,
          preview: text.slice(0, 300),
        };
      }
      const nextAttachments = [...attachments, nextAttachment];
      setAttachments(nextAttachments);
      if (activeSessionId) {
        await syncSessionAttachments(activeSessionId, nextAttachments);
      }
    } catch (err) {
      setAttachmentError(
        err instanceof Error ? err.message : "Failed to attach context file",
      );
    } finally {
      setIsUploadingFile(false);
    }
  }

  async function handleRemoveAttachment(attachment: WorkspaceAttachment) {
    const nextAttachments = attachments.filter((item) => item.id !== attachment.id);
    setAttachments(nextAttachments);
    if (activeSessionId) {
      void syncSessionAttachments(activeSessionId, nextAttachments);
    }
    if (attachment.key && clerkEnabled && !onUploadFile) {
      try {
        const token = getAuthToken ? await getAuthToken() : null;
        await deleteWorkspaceFile({ key: attachment.key, token });
      } catch {
        // Best-effort cleanup in R2; chip is already detached from prompt state.
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void runPrompt(prompt);
  }

  function handleCardAction(action: CardAction, component: CardComponent) {
    setActionNotice(
      `Triggered "${action.label}" (${action.actionId ?? "action"}) from "${component.title}".`,
    );
  }

  const handleTableChange = useCallback(
    (updatedTable: TableComponent) => {
      const nextComponents = components.map((item) =>
        item.id === updatedTable.id ? updatedTable : item,
      );
      setComponents(nextComponents);

      if (activeSessionTransport && activeSessionId && !isStreaming) {
        setIsSavingSession(true);
        setSessionError(null);
        void activeSessionTransport
          .updateSession({
            sessionId: activeSessionId,
            components: nextComponents,
          })
          .then((updated) => {
            setSessions((prev) =>
              prev.map((s) => (s.id === updated.id ? toSummaryFromDetail(updated) : s)),
            );
          })
          .catch((err) => {
            setSessionError(
              err instanceof Error ? err.message : "Failed to save table edits",
            );
          })
          .finally(() => {
            setIsSavingSession(false);
          });
      }
    },
    [activeSessionId, activeSessionTransport, components, isStreaming],
  );

  function handleClearCanvas() {
    if (isStreaming) return;
    setComponents([]);
    setTurns([]);
    setLastTelemetry(null);
    setSelectedTelemetryTurnId(null);
    setActionNotice(null);
    setActiveFilter("all");
    if (activeSessionTransport && activeSessionId) {
      setIsSavingSession(true);
      void activeSessionTransport
        .updateSession({
          sessionId: activeSessionId,
          turns: [],
          components: [],
        })
        .then((updated) => {
          setSessions((prev) =>
            prev.map((s) => (s.id === updated.id ? toSummaryFromDetail(updated) : s)),
          );
        })
        .catch((err) => {
          setSessionError(
            err instanceof Error ? err.message : "Failed to clear persisted session",
          );
        })
        .finally(() => {
          setIsSavingSession(false);
        });
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(320px,420px)_1fr]">
      {/* Left pane: Prompt Composer & Streamed Chat Feed */}
      <section className="flex flex-col rounded-2xl border border-zinc-800 bg-zinc-900/50">
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Copilot Stream</h2>
            <p className="text-[11px] text-zinc-400">
              {clerkEnabled
                ? `Connected to FastAPI SSE (${orgSlug ?? "personal"})`
                : "Preview Mode · Simulated OpenUI SSE Stream"}
            </p>
          </div>
          {!clerkEnabled ? (
            <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-300">
              Preview SSE
            </span>
          ) : (
            <button
              type="button"
              disabled={isStreaming}
              onClick={() => void runPrompt(DEMO_PRESETS[0].prompt, { forceDemo: true })}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
            >
              <Play className="h-3 w-3 text-indigo-400" />
              Demo
            </button>
          )}
        </div>

        {activeSessionTransport ? (
          <div
            data-testid="workspace-session-bar"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950/60 px-4 py-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <History className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
              <select
                aria-label="Workspace session"
                disabled={isStreaming || isLoadingSessions}
                value={activeSessionId ?? ""}
                onChange={(e) => void handleSelectSession(e.target.value)}
                className="min-w-0 flex-1 truncate rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
              >
                {activeSessionId === null ? (
                  <option value="">New unsaved session</option>
                ) : null}
                {sessions.map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.title} ({session.messageCount}m · {session.componentCount}ui)
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span
                data-testid="session-persistence-status"
                className="text-[10px] text-zinc-500"
              >
                {isLoadingSessions
                  ? "Loading..."
                  : isSavingSession
                    ? "Saving..."
                    : activeSessionId
                      ? "Saved"
                      : "New"}
              </span>
              <button
                type="button"
                aria-label="New session"
                disabled={isStreaming}
                onClick={handleNewSession}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 transition hover:border-indigo-500/50 hover:text-zinc-100 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                New
              </button>
              <button
                type="button"
                aria-label="Delete session"
                disabled={!activeSessionId || isStreaming || isSavingSession}
                onClick={() => void handleDeleteActiveSession()}
                className="inline-flex items-center rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>

            {sessionError ? (
              <div
                role="alert"
                className="w-full rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200"
              >
                {sessionError}
              </div>
            ) : null}
          </div>
        ) : null}

        <div
          data-testid="chat-stream-feed"
          className="flex-1 space-y-3 overflow-y-auto p-4 max-h-[520px] min-h-[280px]"
        >
          {turns.length === 0 ? (
            <div className="space-y-3 rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 p-4">
              <p className="text-xs font-medium text-zinc-300">
                Send a prompt or launch a preset to stream Chart, Table, Card, and Diagram components live:
              </p>
              <div className="flex flex-wrap gap-2">
                {DEMO_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => void runPrompt(preset.prompt)}
                    className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-left text-xs text-zinc-200 transition hover:border-indigo-500/50 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            turns.map((turn, idx) => (
              <div
                key={turn.id}
                data-testid={`chat-turn-${turn.role}`}
                className={`rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                  turn.role === "user"
                    ? "border-indigo-500/30 bg-indigo-500/10 text-zinc-100"
                    : "border-zinc-800 bg-zinc-950/70 text-zinc-300"
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  <span>{turn.role === "user" ? "You" : "CanvasFlow"}</span>
                  {turn.telemetry ? (
                    <button
                      type="button"
                      data-testid={`turn-telemetry-trigger-${turn.id}`}
                      aria-label={`Inspect telemetry for message ${idx + 1}`}
                      aria-expanded={selectedTelemetryTurnId === turn.id}
                      onClick={() => setSelectedTelemetryTurnId(turn.id)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/90 px-2 py-0.5 font-mono text-[10px] font-normal normal-case tracking-normal text-zinc-400 transition hover:border-indigo-500/50 hover:text-indigo-200"
                    >
                      <Activity className="h-3 w-3 text-indigo-400" />
                      <span>
                        {turn.telemetry.latencyMs.toFixed(0)}ms · {turn.telemetry.totalTokens}{" "}
                        tok · {formatUsdCost(turn.telemetry.estimatedCostUsd)}
                      </span>
                    </button>
                  ) : null}
                </div>

                {turn.content ? (
                  <p className="whitespace-pre-wrap">{turn.content}</p>
                ) : turn.role === "assistant" && isStreaming ? (
                  <p className="animate-pulse text-zinc-500">Streaming OpenUI response...</p>
                ) : null}

                {turn.componentIds.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {turn.componentIds.map((cmpId) => (
                      <span
                        key={cmpId}
                        className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-indigo-300"
                      >
                        #{cmpId}
                      </span>
                    ))}
                  </div>
                ) : null}

                {turn.error ? (
                  <div
                    role="alert"
                    className="mt-2 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-rose-200"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{turn.error}</span>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-2.5 border-t border-zinc-800 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Model override"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-indigo-500 focus:outline-none"
              >
                {MODEL_OPTIONS.map((opt) => (
                  <option key={opt.value || "auto"} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,.md,.markdown"
                aria-label="Attach context file"
                onChange={(e) => void handleFileSelect(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={isUploadingFile || isStreaming}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-indigo-500/50 hover:text-zinc-100 disabled:opacity-50"
              >
                <Paperclip className="h-3.5 w-3.5 text-indigo-400" />
                {isUploadingFile ? "Uploading..." : "Attach Context"}
              </button>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={requireStructuredUi}
                onChange={(e) => setRequireStructuredUi(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-950 accent-indigo-500"
              />
              Force OpenUI
            </label>
          </div>

          {attachmentError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-200"
            >
              <span>{attachmentError}</span>
              <button
                type="button"
                aria-label="Dismiss attachment error"
                onClick={() => setAttachmentError(null)}
                className="text-rose-300 hover:text-rose-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {attachments.length > 0 ? (
            <div
              data-testid="workspace-attachments-list"
              className="flex flex-wrap gap-1.5"
            >
              {attachments.map((item) => (
                <span
                  key={item.id}
                  data-testid={`attachment-chip-${item.filename}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2 py-1 text-[11px] text-indigo-200"
                >
                  <FileText className="h-3 w-3 text-indigo-300" />
                  <span className="max-w-[140px] truncate font-medium">
                    {item.filename}
                  </span>
                  <span className="font-mono text-[10px] text-indigo-300/80">
                    {formatBytes(item.sizeBytes)}
                  </span>
                  {item.downloadUrl ? (
                    <a
                      href={item.downloadUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open presigned URL for ${item.filename}`}
                      className="text-indigo-300 hover:text-white"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Remove ${item.filename}`}
                    onClick={() => void handleRemoveAttachment(item)}
                    className="text-indigo-300 hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="flex gap-2">
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask for charts, tables, cards, or Mermaid diagrams..."
              aria-label="Prompt input"
              className="flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500 focus:outline-none"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={stopStreaming}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/25"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!prompt.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                Stream
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Right pane: Live Generative UI Canvas */}
      <section className="flex flex-col rounded-2xl border border-zinc-800 bg-zinc-900/30">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Generative UI Canvas
            </h2>
            <span
              data-testid="canvas-component-count"
              className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-300"
            >
              {components.length}
            </span>
            {isStreaming ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                Streaming live
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastTelemetry ? (
              <button
                type="button"
                data-testid="canvas-last-telemetry"
                onClick={() => {
                  const latest = telemetryEntries[telemetryEntries.length - 1];
                  if (latest) {
                    setSelectedTelemetryTurnId(latest.turn.id);
                  }
                }}
                title="Open latest message telemetry drawer"
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-400 transition hover:border-indigo-500/50 hover:text-zinc-200"
              >
                <Activity className="h-3 w-3 text-indigo-400" />
                <span>
                  {lastTelemetry.model} · ${lastTelemetry.estimatedCostUsd.toFixed(4)}
                </span>
              </button>
            ) : null}
            {components.length > 0 ? (
              <button
                type="button"
                disabled={isStreaming}
                onClick={handleClearCanvas}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 border-b border-zinc-800/70 px-4 py-2.5">
          {(["all", ...OPENUI_COMPONENT_TYPES] as const).map((filter) => (
            <button
              key={filter}
              type="button"
              onClick={() => setActiveFilter(filter)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium capitalize transition ${
                activeFilter === filter
                  ? "bg-indigo-600 text-white"
                  : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
            >
              {filter} ({componentCounts[filter] ?? 0})
            </button>
          ))}
        </div>

        {actionNotice ? (
          <div className="mx-4 mt-4 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-200">
            {actionNotice}
          </div>
        ) : null}

        <div data-testid="canvas-component-grid" className="flex-1 space-y-4 p-4">
          {filteredComponents.length === 0 ? (
            <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 bg-zinc-950/50 p-8 text-center">
              <p className="text-sm font-medium text-zinc-300">
                {components.length === 0
                  ? "No OpenUI components streamed yet"
                  : `No ${activeFilter} components in this session`}
              </p>
              <p className="mt-1 max-w-md text-xs text-zinc-500">
                {components.length === 0
                  ? "Ask the copilot on the left or click a preset below to render live Charts, Tables, Cards, and Mermaid Diagrams."
                  : "Switch the filter tab above to view other streamed components."}
              </p>
              {components.length === 0 ? (
                <button
                  type="button"
                  onClick={() => void runPrompt(DEMO_PRESETS[0].prompt)}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Stream Full Component Showcase
                </button>
              ) : null}
            </div>
          ) : (
            filteredComponents.map((component, idx) => (
              <GenerativeUIRenderer
                key={`${activeSessionId ?? "local"}-${component.id}`}
                component={component}
                isLive={isStreaming && idx === filteredComponents.length - 1}
                onCardAction={handleCardAction}
                onTableChange={handleTableChange}
              />
            ))
          )}
        </div>
      </section>

      <TelemetryDrawer
        isOpen={Boolean(activeTelemetryEntry)}
        activeEntry={activeTelemetryEntry}
        allEntries={telemetryEntries}
        onClose={() => setSelectedTelemetryTurnId(null)}
        onSelectTurn={(turnId) => setSelectedTelemetryTurnId(turnId)}
      />
    </div>
  );
}

function ClerkWorkspaceCanvas({
  workspaceId,
  orgSlug,
  streamTransport,
  onUploadFile,
  sessionTransport,
}: {
  workspaceId?: string | null;
  orgSlug?: string | null;
  streamTransport?: StreamTransportFn;
  onUploadFile?: FileUploadFn;
  sessionTransport?: SessionTransport;
}) {
  const { getToken } = useAuth();
  const getAuthToken = useCallback(() => getToken(), [getToken]);

  return (
    <WorkspaceCanvasInner
      clerkEnabled
      workspaceId={workspaceId}
      orgSlug={orgSlug}
      getAuthToken={getAuthToken}
      streamTransport={streamTransport}
      onUploadFile={onUploadFile}
      sessionTransport={sessionTransport}
    />
  );
}

export function WorkspaceCanvas({
  clerkEnabled,
  workspaceId,
  orgSlug,
  streamTransport,
  onUploadFile,
  sessionTransport,
}: WorkspaceCanvasProps) {
  if (clerkEnabled) {
    return (
      <ClerkWorkspaceCanvas
        workspaceId={workspaceId}
        orgSlug={orgSlug}
        streamTransport={streamTransport}
        onUploadFile={onUploadFile}
        sessionTransport={sessionTransport}
      />
    );
  }

  return (
    <WorkspaceCanvasInner
      clerkEnabled={false}
      workspaceId={workspaceId}
      orgSlug={orgSlug}
      streamTransport={streamTransport}
      onUploadFile={onUploadFile}
      sessionTransport={sessionTransport}
    />
  );
}
