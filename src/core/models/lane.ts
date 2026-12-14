/**
 * JARVIS Core — Un solo carril de inferencia, con prioridad (doc de rediseño 05 §7).
 *
 * Los dos modelos comparten una GPU: dos consultas a la vez solo se turnan dentro del servidor. El carril deja pasar una consulta por vez y ordena la espera en dos
 * prioridades: **interactiva** (el enrutador de la sesión, la respuesta de charla, la pregunta al usuario) y **tarea** (todo lo demás). Una interactiva pasa delante de
 * la próxima de tarea, pero no interrumpe la que está en vuelo.
 *
 * La prioridad no viaja por parámetros: quien contesta al usuario envuelve su trabajo en `interactive(fn)` y toda consulta que salga de ahí (por `postJson`) la toma
 * del contexto asíncrono.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { RequestAbortedError } from "../utils.ts";

export type LanePriority = "interactive" | "task";

const context = new AsyncLocalStorage<LanePriority>();

/** Corre `fn` con prioridad interactiva: sus consultas a los modelos pasan delante de las de la tarea en curso. */
export function interactive<T>(fn: () => Promise<T>): Promise<T> {
  return context.run("interactive", fn);
}

/** La prioridad del contexto actual (por defecto, `task`). */
export function currentPriority(): LanePriority {
  return context.getStore() ?? "task";
}

interface Waiter {
  readonly resolve: (release: () => void) => void;
  readonly reject: (error: Error) => void;
  readonly signal: AbortSignal | undefined;
  readonly onAbort: () => void;
}

/** Cola de un lugar con dos prioridades. Exportada para las pruebas; el transporte usa `inferenceLane`. */
export class InferenceLane {
  private busy = false;
  private readonly waiting: Record<LanePriority, Waiter[]> = { interactive: [], task: [] };

  /** Espera el turno; devuelve con qué liberarlo. Un `signal` abortado mientras espera la saca de la cola. */
  acquire(priority: LanePriority, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new RequestAbortedError());
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve, reject) => {
      const queue = this.waiting[priority];
      const waiter: Waiter = {
        resolve,
        reject,
        signal,
        onAbort: () => {
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          reject(new RequestAbortedError());
        },
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      queue.push(waiter);
    });
  }

  /** Consultas esperando turno (para las pruebas y el diagnóstico). */
  get pending(): number {
    return this.waiting.interactive.length + this.waiting.task.length;
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.interactive.shift() ?? this.waiting.task.shift();
      if (next === undefined) {
        this.busy = false;
        return;
      }
      next.signal?.removeEventListener("abort", next.onAbort);
      next.resolve(this.releaser());
    };
  }
}

export const inferenceLane = new InferenceLane();
