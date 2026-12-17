/** Funciones puras y constantes de `useJarvis`: textos de la sesión, estado de los proveedores y lista de tareas. */

import type { ProvidersInitStatus } from "../../types/ui.ts";
import type { ProviderToolDto, ResumeOfferDto, TaskSummary, UnavailableServers, TaskDto } from "../../types/api.ts";
import type { MutableRefObject } from "react";

/** Lo que la sesión le dijo al usuario fuera de una tarea: estado, charla, cola, nota anotada, una duda con botones o la oferta de seguir tras un reinicio. */
export interface SessionNotice {
  text: string;
  clarifyId?: string;
  offer?: ResumeOfferDto;
}

export const FALLBACK_POLL_MS = 5000;
export const DEBOUNCE_TASK_REFRESH_MS = 80;
export const PROVIDERS_WARMUP_POLL_MS = 1200;
export const PROVIDERS_WARMUP_MAX_ATTEMPTS = 6;

export const offerText = (offer: ResumeOfferDto): string =>
  [
    `Se reinició mientras hacía «${offer.request}».`,
    offer.done.length > 0 ? `Quedó hecho: ${offer.done.join("; ")}.` : "",
    offer.uncertain ? `No sé si terminó «${offer.uncertain}».` : "",
    offer.remaining.length > 0 ? `Faltaba: ${offer.remaining.join("; ")}.` : "",
    "¿Sigo?",
  ]
    .filter(Boolean)
    .join(" ");

const countKeys = (obj?: object | null): number => (obj ? Object.keys(obj).length : 0);

export function resolveProvidersStatus(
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

export function upsertSummary(list: TaskSummary[], summary: TaskSummary): TaskSummary[] {
  const idx = list.findIndex((item) => item.id === summary.id);
  if (idx < 0) return [...list, summary];
  const next = [...list];
  next[idx] = summary;
  return next;
}

export interface ViewRefs {
  /** Id de la tarea que se ve; `null` si no hay ninguna. */
  activeTaskId: MutableRefObject<string | null>;
  /** La tarea que se ve, al día con los deltas SSE (el estado de React llega un render después). */
  task: MutableRefObject<TaskDto | null>;
  isInitialSnapshotLoaded: MutableRefObject<boolean>;
  /** El usuario limpió la vista: no se muestra sola una tarea nueva. */
  userClearedView: MutableRefObject<boolean>;
  /** Número de la última consulta de estado: una respuesta con un número viejo se descarta. */
  stateReqSeq: MutableRefObject<number>;
  taskRefreshTimer: MutableRefObject<ReturnType<typeof setTimeout> | null>;
}
