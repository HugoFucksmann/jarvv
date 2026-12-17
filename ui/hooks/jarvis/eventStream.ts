/** Conexión SSE persistente con el backend, con sondeo de respaldo mientras la conexión está caída. */

import type { SseMessage } from "../../types/api.ts";
import { getApiUrl } from "../../utils/apiUrl.ts";
import { FALLBACK_POLL_MS } from "./helpers.ts";

export interface EventStreamHandlers {
  /** La conexión se abrió; `reconnected` es `true` desde la segunda vez. */
  onOpen(reconnected: boolean): void;
  onMessage(message: SseMessage): void;
  /** Error de conexión: el llamador pide el estado por HTTP (se sigue sondeando hasta que la conexión vuelva). */
  onDisconnect(): void;
}

/** Abre `/api/jarvis/events`. Devuelve la función que cierra la conexión y detiene el sondeo. */
export function openEventStream(handlers: EventStreamHandlers): () => void {
  let eventSource: EventSource | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let hasOpenedOnce = false;

  const startFallbackPolling = () => {
    if (!pollTimer) {
      pollTimer = setInterval(handlers.onDisconnect, FALLBACK_POLL_MS);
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
      handlers.onOpen(hasOpenedOnce);
      hasOpenedOnce = true;
    };

    eventSource.onmessage = (msgEvent) => {
      try {
        if (!msgEvent.data || msgEvent.data.trim().startsWith(":")) {
          return;
        }
        const data = JSON.parse(msgEvent.data) as SseMessage;
        if (!data || typeof data.type !== "string") return;
        handlers.onMessage(data);
      } catch {
        // Ignorar comentarios o mensajes no-JSON
      }
    };

    eventSource.onerror = () => {
      startFallbackPolling();
      handlers.onDisconnect();
    };
  } catch (err) {
    console.warn("EventSource failed to connect:", err);
    startFallbackPolling();
    handlers.onDisconnect();
  }

  return () => {
    eventSource?.close();
    stopFallbackPolling();
  };
}
