/** Canal SSE con los cambios de las tareas y la sesión. */

import type express from "express";
import { MAX_SSE_CLIENTS } from "../../core/types/limits.ts";
import type { TaskManager } from "../../core/tasks/manager.ts";
import type { ProviderRegistry } from "../../core/tools/registry.ts";
import type { SessionManager } from "../../core/session/session.ts";
import { text, catalogOf, requestedOrLatest } from "./shared.ts";

/** Bytes que un cliente SSE puede tener pendientes de leer antes de que se lo desconecte. */
const SSE_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** Evento inicial `snapshot` seguido de los eventos de tarea, todos con `id:` y `data:`. */
export function registerEvents(router: express.Router, tasks: TaskManager, registry: ProviderRegistry, getSseKeepAliveMs: () => number, session: SessionManager | null): void {
  let sseClients = 0;
  let nextSseEventId = 1;
  router.get('/events', (req, res) => {
    if (sseClients >= MAX_SSE_CLIENTS) return void res.status(429).json({ error: 'Demasiadas conexiones de eventos abiertas.' });
    sseClients++;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // Un cliente que no lee no puede hacer crecer la memoria del servidor: pasado el tope de bytes sin enviar, se lo desconecta.
    const send = (chunk: string): void => {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength > SSE_MAX_BUFFERED_BYTES) {
        res.destroy();
        return;
      }
      res.write(chunk);
    };
    const sendEvent = (payload: unknown): void => {
      const id = nextSseEventId++;
      send(`id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const { list, id } = requestedOrLatest(tasks, text(req.query.taskId));
    const unsubscribeTasks = tasks.addEventListener((event) => sendEvent(event));
    const unsubscribeSession = session?.addEventListener((event) => sendEvent(event)) ?? (() => undefined);
    const unsubscribe = (): void => {
      unsubscribeTasks();
      unsubscribeSession();
    };
    sendEvent({ type: 'snapshot', task: id ? tasks.get(id) : null, tasks: list, ...catalogOf(registry) });

    const keepAlive = setInterval(() => send(': ping\n\n'), getSseKeepAliveMs());
    let closed = false;
    res.on('close', () => {
      if (closed) return;
      closed = true;
      sseClients--;
      clearInterval(keepAlive);
      unsubscribe();
    });
  });
}

// ───────────────────────── Voz ─────────────────────────

/** Espera el `drain` de `res`; el `close` también destraba (cliente que se fue). Cada espera retira el oyente que no se usó. */
export function waitForDrain(res: express.Response): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = (): void => {
      res.off('drain', done);
      res.off('close', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
  });
}
