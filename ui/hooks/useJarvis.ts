/**
 * React Hook for JARVIS Client
 *
 * Se comunica con el backend JARVIS vía HTTP y SSE (/api/jarvis/*).
 * Hidrata el estado inicial desde el evento SSE `snapshot`, aplica deltas `change.ops` /
 * `waiting` / `paused` / `created.summary` en tiempo real y usa GET /tasks/:id liviano
 * cuando necesita refrescar una tarea puntual (dejando GET /state solo como respaldo).
 */

import { useState, useEffect, useRef, useCallback } from "react";
import type {
  ExecutionMode,
  ProvidersInitStatus,
} from "../types/ui.ts";
import type {
  TaskDto,
  TaskSummary,
  ProviderToolDto,
  UnavailableServers,
  SseMessage,
  StateResponse,
  UserEnvironment,
  EngineLimits,
  MessageReplyDto,
  PendingOfferDto,
  ResumeOfferDto,
} from "../types/api.ts";

/** Lo que la sesión le dijo al usuario fuera de una tarea: estado, charla, cola, nota anotada, una duda con botones o la oferta de seguir tras un reinicio. */
export interface SessionNotice {
  text: string;
  clarifyId?: string;
  offer?: ResumeOfferDto;
}

const offerText = (offer: ResumeOfferDto): string =>
  [
    `Se reinició mientras hacía «${offer.request}».`,
    offer.done.length > 0 ? `Quedó hecho: ${offer.done.join("; ")}.` : "",
    offer.uncertain ? `No sé si terminó «${offer.uncertain}».` : "",
    offer.remaining.length > 0 ? `Faltaba: ${offer.remaining.join("; ")}.` : "",
    "¿Sigo?",
  ]
    .filter(Boolean)
    .join(" ");
import { jarvisApi } from "../services/jarvisApi.ts";
import { getApiUrl } from "../utils/apiUrl.ts";
import { applyOpsToSummary, applyTaskOps, summaryFromDto } from "../utils/applyTaskOps.ts";
import { useSpeakNewResults, useSpeech } from "./useSpeech.ts";

export type { ExecutionMode, ProvidersInitStatus } from "../types/ui.ts";

const FALLBACK_POLL_MS = 5000;
const DEBOUNCE_TASK_REFRESH_MS = 80;
const PROVIDERS_WARMUP_POLL_MS = 1200;
const PROVIDERS_WARMUP_MAX_ATTEMPTS = 6;

const countKeys = (obj?: object | null): number => (obj ? Object.keys(obj).length : 0);

function resolveProvidersStatus(
  discoveredTools: Record<string, ProviderToolDto[]> | undefined | null,
  unavailableServers: UnavailableServers | undefined | null,
  whenEmpty: ProvidersInitStatus
): ProvidersInitStatus {
  const unavailable = countKeys(unavailableServers);
  let serversWithTools = 0;
  let totalTools = 0;
  if (discoveredTools) {
    for (const list of Object.values(discoveredTools)) {
      if (list.length > 0) {
        serversWithTools++;
        totalTools += list.length;
      }
    }
  }
  if (totalTools === 0 && unavailable === 0) return whenEmpty;
  if (unavailable === 0) return "ready";
  return serversWithTools > 0 ? "partial" : "error";
}

function upsertSummary(list: TaskSummary[], summary: TaskSummary): TaskSummary[] {
  const idx = list.findIndex((item) => item.id === summary.id);
  if (idx < 0) return [...list, summary];
  const next = [...list];
  next[idx] = summary;
  return next;
}

export function useJarvis() {
  const activeTaskIdRef = useRef<string | null>(null);
  const taskRef = useRef<TaskDto | null>(null);
  const isInitialSnapshotLoaded = useRef(false);
  const userClearedViewRef = useRef(false);
  const stateReqSeqRef = useRef(0);
  const taskRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [task, setTask] = useState<TaskDto | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [discoveredTools, setDiscoveredTools] = useState<Record<string, ProviderToolDto[]>>({});
  const [unavailableServers, setUnavailableServers] = useState<UnavailableServers>({});
  const [mode, setMode] = useState<ExecutionMode>("reactive");
  const [error, setError] = useState<string | null>(null);
  const [providersInitStatus, setProvidersInitStatus] = useState<ProvidersInitStatus>("loading");
  const [environment, setEnvironment] = useState<UserEnvironment | null>(null);
  const [limits, setLimits] = useState<EngineLimits | null>(null);
  const [autoMode, setAutoMode] = useState<boolean>(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(false);
  const [sessionNotice, setSessionNotice] = useState<SessionNotice | null>(null);
  const [pendingOffers, setPendingOffers] = useState<PendingOfferDto[]>([]);
  const { speak, stop: stopSpeech, status: speechStatus } = useSpeech(setError);
  useSpeakNewResults(task?.task.id ?? null, task?.result?.text ?? null, voiceEnabled, speak, stopSpeech);

  const resolveTaskId = useCallback(
    (explicit?: string): string | undefined =>
      explicit?.trim() ? explicit : activeTaskIdRef.current || taskRef.current?.task.id || undefined,
    []
  );

  const resolveWaitId = useCallback((): string | undefined => {
    const current = taskRef.current?.waiting;
    if (!current) return undefined;
    if (current.kind === "list" || current.kind === "approval") {
      return current.request.id;
    }
    if (current.kind === "question") {
      return current.question.id;
    }
    return undefined;
  }, []);

  const runAction = useCallback(
    async <T>(action: () => Promise<T>, fallbackMessage: string): Promise<T | undefined> => {
      try {
        setError(null);
        return await action();
      } catch (err) {
        console.error(fallbackMessage, err);
        setError(err instanceof Error && err.message ? err.message : fallbackMessage);
        return undefined;
      }
    },
    []
  );

  const runAccepted = useCallback(
    async (action: () => Promise<unknown>, fallbackMessage: string): Promise<boolean> =>
      (await runAction(async () => {
        await action();
        return true;
      }, fallbackMessage)) === true,
    [runAction]
  );

  // -------------------------------------------------------------------------
  // Hidratación y refresco liviano por tarea
  // -------------------------------------------------------------------------

  const applyTaskDto = useCallback((fetched: TaskDto, explicit = false) => {
    const currentViewedId = activeTaskIdRef.current;
    const isSameViewedTask = Boolean(currentViewedId && fetched.task.id === currentViewedId);
    const isInitialLoad = !isInitialSnapshotLoaded.current && !userClearedViewRef.current;
    const canAutoShowNew = !currentViewedId && !userClearedViewRef.current;

    if (explicit || isSameViewedTask || isInitialLoad || canAutoShowNew) {
      const isNewViewedTask = currentViewedId !== fetched.task.id;
      isInitialSnapshotLoaded.current = true;
      userClearedViewRef.current = false;
      activeTaskIdRef.current = fetched.task.id;
      taskRef.current = fetched;
      setTask(fetched);
      if (fetched.task.mode && (isNewViewedTask || fetched.task.state === "running")) {
        setMode(fetched.task.mode);
      }
    }
  }, []);

  const applySnapshot = useCallback(
    (data: Omit<StateResponse, never>, explicitTaskId?: string) => {
      if (data.tasks) {
        setTasks(data.tasks);
      }

      if (data.task) {
        const explicit = Boolean(explicitTaskId && data.task.task.id === explicitTaskId);
        applyTaskDto(data.task, explicit);
      } else if (!activeTaskIdRef.current) {
        isInitialSnapshotLoaded.current = true;
        setTask(null);
        taskRef.current = null;
      }

      setDiscoveredTools(data.discoveredTools ?? {});
      setUnavailableServers(data.unavailableServers ?? {});
      setProvidersInitStatus(resolveProvidersStatus(data.discoveredTools, data.unavailableServers, "loading"));
    },
    [applyTaskDto]
  );

  const fetchState = useCallback(
    async (explicitTaskId?: string) => {
      const reqSeq = ++stateReqSeqRef.current;
      try {
        const qTaskId = explicitTaskId || activeTaskIdRef.current || undefined;
        const data = await jarvisApi.getState(qTaskId);
        if (reqSeq !== stateReqSeqRef.current) return;
        applySnapshot(data, explicitTaskId);
      } catch (err) {
        if (reqSeq !== stateReqSeqRef.current) return;
        console.warn("Failed to fetch JARVIS state from backend:", err);
        setProvidersInitStatus((prev) => (prev === "loading" ? "error" : prev));
      }
    },
    [applySnapshot]
  );

  const refreshTask = useCallback(
    async (taskId: string, explicit = false) => {
      const reqSeq = ++stateReqSeqRef.current;
      try {
        const fetched = await jarvisApi.getTask(taskId);
        if (reqSeq !== stateReqSeqRef.current) return;
        setTasks((prev) => upsertSummary(prev, summaryFromDto(fetched)));
        applyTaskDto(fetched, explicit);
      } catch (err) {
        if (reqSeq !== stateReqSeqRef.current) return;
        console.warn("Failed to fetch task:", err);
      }
    },
    [applyTaskDto]
  );

  const fetchStateRef = useRef(fetchState);
  const refreshTaskRef = useRef(refreshTask);
  useEffect(() => {
    fetchStateRef.current = fetchState;
    refreshTaskRef.current = refreshTask;
  }, [fetchState, refreshTask]);

  const scheduleTaskRefresh = useCallback((taskId: string) => {
    if (taskRefreshTimerRef.current) {
      clearTimeout(taskRefreshTimerRef.current);
    }
    taskRefreshTimerRef.current = setTimeout(() => {
      void refreshTaskRef.current(taskId);
    }, DEBOUNCE_TASK_REFRESH_MS);
  }, []);

  // Si la página abre antes de que termine el discoverAll() de arranque, consulta caché en /state unas pocas veces sin bloquear.
  useEffect(() => {
    if (providersInitStatus !== "loading") return;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts++;
      if (attempts > PROVIDERS_WARMUP_MAX_ATTEMPTS) {
        clearInterval(timer);
        // Agotados los intentos sin que el servidor responda con herramientas: no se queda en «Inicializando…» para siempre.
        setProvidersInitStatus((prev) => (prev === "loading" ? "error" : prev));
        return;
      }
      void fetchStateRef.current();
    }, PROVIDERS_WARMUP_POLL_MS);
    return () => clearInterval(timer);
  }, [providersInitStatus]);

  // -------------------------------------------------------------------------
  // Conexión SSE persistente
  // -------------------------------------------------------------------------

  useEffect(() => {
    void jarvisApi.getEnvironment().then(setEnvironment).catch(() => {});
    void jarvisApi.getLimits().then(setLimits).catch(() => {});
    void jarvisApi
      .getSession()
      .then((s) => {
        if (s.offer) setSessionNotice({ text: offerText(s.offer), offer: s.offer });
        setPendingOffers(s.pending ?? []);
      })
      .catch(() => {});
    void jarvisApi
      .getConfig()
      .then((cfg) => {
        setAutoMode(Boolean(cfg.autoMode));
        setVoiceEnabled(Boolean(cfg.voiceEnabled));
      })
      .catch(() => {});

    let eventSource: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let hasOpenedOnce = false;

    const startFallbackPolling = () => {
      if (!pollTimer) {
        pollTimer = setInterval(() => void fetchStateRef.current(), FALLBACK_POLL_MS);
      }
    };

    const stopFallbackPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    try {
      eventSource = new EventSource(getApiUrl("/api/jarvis/events"));

      eventSource.onopen = () => {
        stopFallbackPolling();
        if (hasOpenedOnce && activeTaskIdRef.current) {
          void refreshTaskRef.current(activeTaskIdRef.current);
        }
        hasOpenedOnce = true;
      };

      eventSource.onmessage = (msgEvent) => {
        try {
          if (!msgEvent.data || msgEvent.data.trim().startsWith(":")) {
            return;
          }
          const data = JSON.parse(msgEvent.data) as SseMessage;
          if (!data || typeof data.type !== "string") return;

          if (data.type === "snapshot") {
            stateReqSeqRef.current++;
            applySnapshot(data);
            return;
          }

          if (data.type === "session_offer") {
            setSessionNotice(data.offer ? { text: offerText(data.offer), offer: data.offer } : (prev) => (prev?.offer ? null : prev));
            return;
          }

          // Una tarea que la sesión lanzó desde la interfaz (también un pedido que esperaba en la cola): pasa a ser la que se ve.
          if (data.type === "session_task") {
            if (data.channel === "ui" && activeTaskIdRef.current !== data.taskId) {
              activeTaskIdRef.current = data.taskId;
              userClearedViewRef.current = false;
              void refreshTaskRef.current(data.taskId);
            }
            return;
          }

          if (data.type === "session_turn") return;

          if (data.type === "session_pending") {
            const { offer, done } = data;
            setPendingOffers((prev) => {
              const rest = prev.filter((o) => o.id !== done && o.id !== offer?.id);
              return offer ? [...rest, offer] : rest;
            });
            return;
          }

          if (data.type === "created") {
            setTasks((prev) => upsertSummary(prev, data.summary));
            if (!activeTaskIdRef.current && !userClearedViewRef.current) {
              void refreshTaskRef.current(data.taskId);
            }
            return;
          }

          if (data.type === "change") {
            setTasks((prev) =>
              prev.map((item) => (item.id === data.taskId ? applyOpsToSummary(item, data.n, data.ops) : item))
            );
            const current = taskRef.current;
            if (current && current.task.id === data.taskId) {
              if (data.n === current.n + 1) {
                const next = applyTaskOps(current, data.n, data.ops);
                taskRef.current = next;
                setTask(next);
              } else if (data.n > current.n + 1) {
                scheduleTaskRefresh(data.taskId);
              }
            }
            return;
          }

          if (data.type === "waiting") {
            setTasks((prev) =>
              prev.map((item) =>
                item.id === data.taskId ? { ...item, waiting: data.waiting?.kind ?? null } : item
              )
            );
            const current = taskRef.current;
            if (current && current.task.id === data.taskId) {
              const next = { ...current, waiting: data.waiting };
              taskRef.current = next;
              setTask(next);
            }
            return;
          }

          if (data.type === "paused") {
            const current = taskRef.current;
            if (current && current.task.id === data.taskId) {
              const next = { ...current, paused: data.paused };
              taskRef.current = next;
              setTask(next);
            }
          }
        } catch {
          // Ignorar comentarios o mensajes no-JSON
        }
      };

      eventSource.onerror = () => {
        startFallbackPolling();
        void fetchStateRef.current();
      };
    } catch (err) {
      console.warn("EventSource failed to connect:", err);
      startFallbackPolling();
      void fetchStateRef.current();
    }

    return () => {
      if (taskRefreshTimerRef.current) clearTimeout(taskRefreshTimerRef.current);
      eventSource?.close();
      stopFallbackPolling();
    };
  }, [applySnapshot, scheduleTaskRefresh]);

  // -------------------------------------------------------------------------
  // Acciones sobre la tarea
  // -------------------------------------------------------------------------

  /** Lo que contestó la sesión: una tarea nueva pasa a verse; un texto o una duda se muestran en el aviso de la sesión. */
  const applyReply = useCallback((reply: MessageReplyDto) => {
    if (reply.route === "new_task" && reply.taskId) {
      setSessionNotice(null);
      stateReqSeqRef.current++;
      isInitialSnapshotLoaded.current = true;
      userClearedViewRef.current = false;
      activeTaskIdRef.current = reply.taskId;
      void refreshTaskRef.current(reply.taskId, true);
      return;
    }
    // Una propuesta de memoria llega también como oferta pendiente (evento `session_pending`), con sus botones.
    if (reply.pending) return;
    if (reply.clarify) setSessionNotice({ text: reply.clarify.question, clarifyId: reply.clarify.id });
    else if (reply.reply) setSessionNotice({ text: reply.reply });
  }, []);

  const runTask = useCallback(
    async (message: string, executionMode?: ExecutionMode): Promise<boolean> => {
      if (!message.trim()) return false;

      const effectiveMode = executionMode || mode;
      if (executionMode && executionMode !== mode) {
        setMode(executionMode);
      }

      return runAccepted(async () => {
        applyReply(await jarvisApi.sendMessage(message, effectiveMode));
      }, "Error al enviar el mensaje.");
    },
    [mode, runAccepted, applyReply]
  );

  const resolveClarify = useCallback(
    async (choice: "task" | "new"): Promise<boolean> => {
      const id = sessionNotice?.clarifyId;
      if (!id) return false;
      setSessionNotice(null);
      return runAccepted(async () => applyReply(await jarvisApi.resolveClarify(id, choice)), "Error al enviar la elección.");
    },
    [sessionNotice, runAccepted, applyReply]
  );

  const resolveOffer = useCallback(
    async (choice: "redo" | "skip" | "no"): Promise<boolean> => {
      const id = sessionNotice?.offer?.id;
      if (!id) return false;
      setSessionNotice(null);
      return runAccepted(async () => applyReply(await jarvisApi.resolveOffer(id, choice)), "Error al responder la oferta.");
    },
    [sessionNotice, runAccepted, applyReply]
  );

  const dismissSessionNotice = useCallback(() => setSessionNotice(null), []);

  /** Guarda o descarta una oferta. Devuelve el mensaje de la sesión, o el error (la oferta sigue abierta, por ejemplo si el valor parecía un secreto). */
  const resolvePending = useCallback(
    async (body: { id: string; choice: "save" | "discard"; key?: string; value?: string; trigger?: string }): Promise<string> => {
      try {
        const res = await jarvisApi.resolvePending(body);
        setPendingOffers((prev) => prev.filter((o) => o.id !== body.id));
        return res.message;
      } catch (err) {
        return err instanceof Error ? err.message : "No se pudo guardar.";
      }
    },
    []
  );

  const cancelTask = useCallback(
    async (explicitTaskId?: string): Promise<boolean> => {
      const res = await runAction(async () => {
        const targetId = resolveTaskId(explicitTaskId);
        const result = await jarvisApi.cancelTask(targetId);
        if (targetId) await refreshTask(targetId);
        return result;
      }, "Error al cancelar la tarea.");
      return Boolean(res);
    },
    [runAction, resolveTaskId, refreshTask]
  );

  const confirmList = useCallback(
    (items?: string[]): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.confirmList(targetId, resolveWaitId(), items);
        if (targetId) await refreshTask(targetId);
      }, "Error al confirmar la lista."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const rejectList = useCallback(
    (): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.rejectList(targetId, resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al rechazar la lista."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const modifyList = useCallback(
    (feedback: string): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.modifyList(feedback, targetId, resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al pedir cambios en la lista."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const provideUserAnswer = useCallback(
    (answer: string): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId();
        await jarvisApi.provideUserAnswer(answer, targetId, resolveWaitId());
        if (targetId) await refreshTask(targetId);
      }, "Error al enviar respuesta interactiva."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const approvePending = useCallback(
    async (explicitTaskId?: string, explicitWaitId?: string, remember = false): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId(explicitTaskId);
        await jarvisApi.approvePending(
          targetId,
          explicitWaitId || resolveWaitId(),
          remember
        );
        if (targetId) await refreshTask(targetId);
      }, "Error al aprobar la operación pendiente."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const denyPending = useCallback(
    async (reason?: string, explicitTaskId?: string, explicitWaitId?: string): Promise<boolean> =>
      runAccepted(async () => {
        const targetId = resolveTaskId(explicitTaskId);
        await jarvisApi.denyPending(
          reason,
          targetId,
          explicitWaitId || resolveWaitId()
        );
        if (targetId) await refreshTask(targetId);
      }, "Error al denegar la operación pendiente."),
    [runAccepted, resolveTaskId, resolveWaitId, refreshTask]
  );

  const refreshDiscovery = useCallback(async () => {
    setProvidersInitStatus("loading");
    const data = await runAction(
      () => jarvisApi.refreshDiscovery(),
      "Error al refrescar el catálogo de herramientas."
    );
    if (!data) {
      setProvidersInitStatus("error");
      return;
    }
    setDiscoveredTools(data.tools);
    if (data.unavailableServers) setUnavailableServers(data.unavailableServers);
    setProvidersInitStatus(resolveProvidersStatus(data.tools, data.unavailableServers, "error"));
  }, [runAction]);

  const refreshConfig = useCallback(async () => {
    try {
      const cfg = await jarvisApi.getConfig();
      setAutoMode(Boolean(cfg.autoMode));
      setVoiceEnabled(Boolean(cfg.voiceEnabled));
    } catch (e) {
      console.warn("Failed to refresh config in hook:", e);
    }
  }, []);

  const toggleAutoMode = useCallback(
    async (forced?: boolean) => {
      const nextVal = forced !== undefined ? forced : !autoMode;
      try {
        const updated = await jarvisApi.updateConfig({ autoMode: nextVal });
        setAutoMode(Boolean(updated.autoMode));
        return Boolean(updated.autoMode);
      } catch (err) {
        console.error("Error updating autoMode:", err);
        setError(err instanceof Error ? err.message : "Error al actualizar modo automático");
        return autoMode;
      }
    },
    [autoMode]
  );

  const clearTaskView = useCallback(() => {
    stateReqSeqRef.current++;
    if (taskRefreshTimerRef.current) {
      clearTimeout(taskRefreshTimerRef.current);
      taskRefreshTimerRef.current = null;
    }
    userClearedViewRef.current = true;
    activeTaskIdRef.current = null;
    taskRef.current = null;
    setTask(null);
    setError(null);
  }, []);

  const selectHistoricalTask = useCallback(
    async (taskId: string) => {
      const reqSeq = ++stateReqSeqRef.current;
      try {
        const fetched = await jarvisApi.getTask(taskId);
        if (reqSeq !== stateReqSeqRef.current) return;
        setTasks((prev) => upsertSummary(prev, summaryFromDto(fetched)));
        applyTaskDto(fetched, true);
        setError(null);
      } catch (e) {
        if (reqSeq !== stateReqSeqRef.current) return;
        console.warn("Failed to retrieve historical task:", e);
        setError(
          e instanceof Error && e.message
            ? e.message
            : "La tarea seleccionada ya no está disponible en el servidor."
        );
      }
    },
    [applyTaskDto]
  );

  const clearError = useCallback(() => setError(null), []);

  const waiting = task?.waiting ?? null;
  const paused = task?.task.state === "running" ? (task.paused ?? null) : null;
  const isExecuting = task?.task.state === "running";
  const isWaiting = waiting !== null;
  const isPaused = paused !== null;

  return {
    task,
    allTasks: tasks,
    mode,
    setMode,
    waiting,
    waitingKind: waiting?.kind ?? null,
    isWaiting,
    paused,
    isPaused,
    isExecuting,
    discoveredTools,
    unavailableServers,
    providersInitStatus,
    error,
    clearError,
    runTask,
    sessionNotice,
    resolveClarify,
    resolveOffer,
    dismissSessionNotice,
    pendingOffers,
    resolvePending,
    cancelTask,
    confirmList,
    rejectList,
    modifyList,
    provideUserAnswer,
    approvePending,
    denyPending,
    refreshDiscovery,
    refreshConfig,
    environment,
    limits,
    autoMode,
    voiceEnabled,
    speechStatus,
    speak,
    stopSpeech,
    toggleAutoMode,
    clearTaskView,
    selectHistoricalTask,
  };
}
