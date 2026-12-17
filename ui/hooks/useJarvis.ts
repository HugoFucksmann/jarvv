/**
 * React Hook for JARVIS Client
 *
 * Se comunica con el backend JARVIS vía HTTP y SSE (/api/jarvis/*).
 * Hidrata el estado inicial desde el evento SSE `snapshot`, aplica deltas `change.ops` /
 * `waiting` / `paused` / `created.summary` en tiempo real y usa GET /tasks/:id liviano
 * cuando necesita refrescar una tarea puntual (dejando GET /state solo como respaldo).
 *
 * Este archivo reúne el estado y la hidratación; el resto vive en `./jarvis/`:
 * `eventStream` (conexión SSE), `sseMessages` (qué hace cada mensaje), `useSessionActions` y `useTaskControls` (acciones del usuario).
 */

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import type { ExecutionMode, ProvidersInitStatus } from "../types/ui.ts";
import type {
  TaskDto,
  TaskSummary,
  ProviderToolDto,
  UnavailableServers,
  StateResponse,
  UserEnvironment,
  EngineLimits,
  PendingOfferDto,
} from "../types/api.ts";
import { jarvisApi } from "../services/jarvisApi.ts";
import { summaryFromDto } from "../utils/applyTaskOps.ts";
import { openEventStream } from "./jarvis/eventStream.ts";
import {
  DEBOUNCE_TASK_REFRESH_MS,
  offerText,
  PROVIDERS_WARMUP_MAX_ATTEMPTS,
  PROVIDERS_WARMUP_POLL_MS,
  resolveProvidersStatus,
  upsertSummary,
  type SessionNotice,
} from "./jarvis/helpers.ts";
import { handleSseMessage } from "./jarvis/sseMessages.ts";
import { useSessionActions } from "./jarvis/useSessionActions.ts";
import { useTaskControls } from "./jarvis/useTaskControls.ts";
import type { ViewRefs } from "./jarvis/helpers.ts";
import { useSpeakNewResults, useSpeech } from "./useSpeech.ts";

export type { ExecutionMode, ProvidersInitStatus } from "../types/ui.ts";
export type { SessionNotice } from "./jarvis/helpers.ts";

export function useJarvis() {
  const activeTaskIdRef = useRef<string | null>(null);
  const taskRef = useRef<TaskDto | null>(null);
  const isInitialSnapshotLoaded = useRef(false);
  const userClearedViewRef = useRef(false);
  const stateReqSeqRef = useRef(0);
  const taskRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refs = useMemo<ViewRefs>(
    () => ({
      activeTaskId: activeTaskIdRef,
      task: taskRef,
      isInitialSnapshotLoaded,
      userClearedView: userClearedViewRef,
      stateReqSeq: stateReqSeqRef,
      taskRefreshTimer: taskRefreshTimerRef,
    }),
    []
  );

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

    const context = {
      refs,
      setTask,
      setTasks,
      setSessionNotice,
      setPendingOffers,
      applySnapshot,
      refreshTask: (taskId: string) => void refreshTaskRef.current(taskId),
      scheduleTaskRefresh,
    };
    const closeStream = openEventStream({
      onOpen: (reconnected) => {
        if (reconnected && activeTaskIdRef.current) void refreshTaskRef.current(activeTaskIdRef.current);
      },
      onMessage: (message) => handleSseMessage(message, context),
      onDisconnect: () => void fetchStateRef.current(),
    });

    return () => {
      if (taskRefreshTimerRef.current) clearTimeout(taskRefreshTimerRef.current);
      closeStream();
    };
  }, [refs, applySnapshot, scheduleTaskRefresh]);

  // -------------------------------------------------------------------------
  // Acciones del usuario
  // -------------------------------------------------------------------------

  const { runTask, resolveClarify, resolveOffer, dismissSessionNotice, resolvePending } = useSessionActions({
    refs,
    mode,
    setMode,
    sessionNotice,
    setSessionNotice,
    setPendingOffers,
    runAccepted,
    refreshTask,
  });

  const { cancelTask, confirmList, rejectList, modifyList, provideUserAnswer, approvePending, denyPending } = useTaskControls({
    runAction,
    runAccepted,
    resolveTaskId,
    resolveWaitId,
    refreshTask,
  });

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
