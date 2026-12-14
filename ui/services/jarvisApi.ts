/**
 * Client API Service for JARVIS Backend
 * Centralizes all HTTP communications with /api/jarvis/*
 * Los tipos del cable viven en ../types/api.ts.
 */

import { getApiUrl } from "../utils/apiUrl.ts";
import type {
  ConfigPatch,
  DiscoveryResponse,
  EngineLimits,
  ExecutionMode,
  InitiateTaskResponse,
  JarvisConfig,
  MemoryFactDto,
  MessageReplyDto,
  OkResponse,
  RoutineDto,
  SessionDto,
  StateResponse,
  TaskDto,
  UserEnvironment,
} from "../types/api.ts";

export type {
  BlacklistEntry,
  ConfigPatch,
  DiscoveryResponse,
  EngineLimits,
  InitiateTaskResponse,
  JarvisConfig,
  OkResponse,
  StateResponse,
  TaskDto,
  TaskSummary,
  UnavailableServers,
  UserEnvironment,
  Waiting,
  WaitingApproval,
  WaitingList,
  WaitingQuestion,
} from "../types/api.ts";

async function handleResponse<T>(res: Response, defaultErrorMsg: string): Promise<T> {
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `${defaultErrorMsg} (HTTP ${res.status})`);
  }
  return res.json();
}

async function request<T>(path: string, errorMsg: string, init?: RequestInit): Promise<T> {
  const res = await fetch(getApiUrl(path), init);
  return handleResponse<T>(res, errorMsg);
}

async function requestText(path: string, errorMsg: string, init?: RequestInit): Promise<string> {
  const res = await fetch(getApiUrl(path), init);
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `${errorMsg} (HTTP ${res.status})`);
  }
  return res.text();
}

function post<T>(path: string, body: object, errorMsg: string): Promise<T> {
  return request<T>(path, errorMsg, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function taskBody(
  taskId?: string,
  waitId?: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (taskId) body.taskId = taskId;
  if (waitId) body.waitId = waitId;
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== "") body[key] = value;
  }
  return body;
}

/** Una entrada del diario de deshacer que todavía se puede revertir (doc de rediseño 07). */
export interface UndoEntryDto {
  id: string;
  taskId: string;
  callId: string;
  tool: string;
  coverage: "full" | "partial" | "manual";
  summary: string;
  /** Por qué revertirla pisaría algo que cambió después, o null. */
  conflict: string | null;
}

export interface UndoResultDto {
  id: string;
  outcome: "undone" | "conflict" | "failed";
  detail: string;
}

export const jarvisApi = {
  /** Lo que se puede deshacer de una tarea, de lo más nuevo a lo más viejo. */
  undoPreview(taskId: string): Promise<{ entries: UndoEntryDto[] }> {
    return request(`/api/jarvis/undo?taskId=${encodeURIComponent(taskId)}`, "Error al consultar el diario de deshacer");
  },

  /** Revierte lo elegido (todas las entradas de la tarea, o `ids`). `force` restaura también lo que cambió después. */
  undo(body: { taskId?: string; ids?: string[]; force?: boolean }): Promise<{ results: UndoResultDto[] }> {
    return post("/api/jarvis/undo", body, "Error al deshacer");
  },

  /** Obtiene el snapshot de estado del backend. */
  getState(taskId?: string): Promise<StateResponse> {
    const query = taskId ? `?taskId=${encodeURIComponent(taskId)}` : "";
    return request<StateResponse>(`/api/jarvis/state${query}`, "Error al obtener el estado");
  },

  /** Obtiene el estado completo de una tarea individual (liviano, sin catálogo ni listado). */
  getTask(taskId: string): Promise<TaskDto> {
    return request<TaskDto>(
      `/api/jarvis/tasks/${encodeURIComponent(taskId)}`,
      "Error al obtener el estado de la tarea"
    );
  },

  /** Un mensaje a la sesión (doc 05): sin tarea en curso lanza una; con una, la sesión decide si es respuesta, nota, estado, charla o pedido nuevo (cola). */
  sendMessage(message: string, mode?: ExecutionMode): Promise<MessageReplyDto> {
    return post("/api/jarvis/message", { message: message.trim(), channel: "ui", ...(mode ? { mode } : {}) }, "Error al enviar el mensaje");
  },

  /** La elección ante una duda del enrutador: el mensaje era para la tarea en curso o es algo nuevo. */
  resolveClarify(id: string, choice: "task" | "new"): Promise<MessageReplyDto> {
    return post("/api/jarvis/message/clarify", { id, choice }, "Error al enviar la elección");
  },

  /** La respuesta a la oferta de seguir tras un reinicio. */
  resolveOffer(id: string, choice: "redo" | "skip" | "no"): Promise<MessageReplyDto> {
    return post("/api/jarvis/session/resume", { id, choice, channel: "ui" }, "Error al responder la oferta");
  },

  /** Guarda o descarta una oferta de guardar; con `save` puede llevar la clave y el valor corregidos o la frase de la rutina. */
  resolvePending(body: { id: string; choice: "save" | "discard"; key?: string; value?: string; trigger?: string; name?: string }): Promise<{ ok: boolean; message: string }> {
    return post("/api/jarvis/session/pending", body, "Error al guardar");
  },

  listMemory(): Promise<{ facts: MemoryFactDto[] }> {
    return request("/api/jarvis/memory", "Error al leer la memoria");
  },

  forget(key: string): Promise<OkResponse> {
    return post("/api/jarvis/memory/delete", { key }, "Error al borrar el dato");
  },

  remember(key: string, value: string): Promise<{ fact: MemoryFactDto }> {
    return post("/api/jarvis/memory", { key, value }, "Error al guardar el dato");
  },

  listRoutines(): Promise<{ routines: RoutineDto[] }> {
    return request("/api/jarvis/routines", "Error al leer las rutinas");
  },

  deleteRoutine(name: string): Promise<OkResponse> {
    return post("/api/jarvis/routines/delete", { name }, "Error al borrar la rutina");
  },

  getSession(): Promise<SessionDto> {
    return request<SessionDto>("/api/jarvis/session", "Error al consultar la sesión");
  },

  /** Inicia una nueva tarea en el backend, sin pasar por la sesión. */
  initiateTask(message: string, mode?: ExecutionMode): Promise<InitiateTaskResponse> {
    const body: { message: string; mode?: ExecutionMode } = { message: message.trim() };
    if (mode) body.mode = mode;
    return post("/api/jarvis/process", body, "Error al iniciar la tarea");
  },

  /** Cancela una tarea activa. Sin taskId, el backend cancela la última tarea abierta. */
  cancelTask(taskId?: string): Promise<OkResponse> {
    return post("/api/jarvis/cancel", taskBody(taskId), "Error al cancelar la tarea");
  },

  /** Confirma la lista de pendientes propuesta en modo deliberativo. Con `items`, es la lista que dejó el usuario al editarla. */
  confirmList(taskId?: string, waitId?: string, items?: string[]): Promise<OkResponse> {
    return post(
      "/api/jarvis/confirm-list",
      taskBody(taskId, waitId, items === undefined ? undefined : { items }),
      "Error al confirmar la lista"
    );
  },

  /** Rechaza la lista propuesta (la tarea se cancela). */
  rejectList(taskId?: string, waitId?: string): Promise<OkResponse> {
    return post("/api/jarvis/reject-list", taskBody(taskId, waitId), "Error al rechazar la lista");
  },

  /** Pide al modelo que rehaga la lista con una instrucción del usuario (feedback). */
  modifyList(feedback: string, taskId?: string, waitId?: string): Promise<OkResponse> {
    return post(
      "/api/jarvis/modify-list",
      taskBody(taskId, waitId, { feedback }),
      "Error al pedir cambios en la lista"
    );
  },

  /** Envía la respuesta del usuario a una pregunta interactiva abierta. */
  provideUserAnswer(answer: string, taskId?: string, waitId?: string): Promise<OkResponse> {
    return post(
      "/api/jarvis/user-answer",
      taskBody(taskId, waitId, { answer }),
      "Error al enviar respuesta interactiva"
    );
  },

  /** Aprueba una operación sensible pendiente de Guard; con `remember`, también las idénticas durante la tarea (solo en la tarea, en RAM). */
  approvePending(taskId?: string, waitId?: string, remember = false): Promise<OkResponse> {
    return post("/api/jarvis/approve", taskBody(taskId, waitId, remember ? { remember: true } : {}), "Error al aprobar la operación");
  },

  /** Deniega una operación pendiente de Guard con motivo opcional. */
  denyPending(reason?: string, taskId?: string, waitId?: string): Promise<OkResponse> {
    return post(
      "/api/jarvis/deny",
      taskBody(taskId, waitId, { reason }),
      "Error al denegar la operación"
    );
  },

  /**
   * Refresca el catálogo de Discovery forzando relectura de servidores stdio.
   */
  async refreshDiscovery(): Promise<DiscoveryResponse> {
    const data = await request<DiscoveryResponse>(
      "/api/jarvis/refresh-discovery",
      "Error al refrescar el catálogo de herramientas",
      { method: "POST" }
    );
    if (data.error) throw new Error(data.error);
    return data;
  },

  /** Obtiene la configuración actual de servicios externos. */
  getConfig(): Promise<JarvisConfig> {
    return request<JarvisConfig>("/api/jarvis/config", "Error al obtener la configuración");
  },

  /** Actualiza la configuración en el backend (parche parcial). */
  updateConfig(patch: ConfigPatch): Promise<JarvisConfig> {
    return post<JarvisConfig>("/api/jarvis/config", patch, "Error al guardar la configuración");
  },

  /** Obtiene la información del entorno del sistema y carpetas conocidas de la PC. */
  getEnvironment(): Promise<UserEnvironment> {
    return request<UserEnvironment>("/api/jarvis/environment", "Error al obtener el entorno");
  },

  /** Obtiene los límites de presupuesto y ejecución del motor JARVIS. */
  getLimits(): Promise<EngineLimits> {
    return request<EngineLimits>("/api/jarvis/limits", "Error al obtener los límites");
  },

  /** Obtiene el texto crudo de una referencia de la tarea. */
  getRefContent(taskId: string, refId: string): Promise<string> {
    return requestText(
      `/api/jarvis/tasks/${encodeURIComponent(taskId)}/refs/${encodeURIComponent(refId)}`,
      "Error al obtener el contenido de la referencia"
    );
  },

  /** Obtiene la traza de auditoría de una tarea terminada (formato summary Markdown o json). */
  getTrace(taskId: string, format: "summary" | "json" | "full" = "summary"): Promise<string> {
    return requestText(
      `/api/jarvis/tasks/${encodeURIComponent(taskId)}/trace?format=${encodeURIComponent(format)}`,
      "Error al obtener la traza de la tarea"
    );
  },
};
