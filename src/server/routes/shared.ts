/** Ayudas comunes de las rutas: lectura de campos del cuerpo y datos que varias rutas comparten. */

import type { TaskManager } from "../../core/tasks/manager.ts";
import type { ProviderRegistry } from "../../core/tools/registry.ts";
import { TASK_MODES } from "../../core/ctx/index.ts";
import type { TaskMode } from "../../core/ctx/index.ts";

/** Texto no vacío (recortado) o `undefined`. */
export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function isMode(value: unknown): value is TaskMode {
  return typeof value === 'string' && (TASK_MODES as readonly string[]).includes(value);
}

export const messageOf = (err: unknown, fallback: string): string => (err instanceof Error ? err.message : fallback);

/** El catálogo de herramientas que ven la interfaz y el evento inicial de SSE (cacheado: no bloquea en `discoverAll`). */
export const catalogOf = (registry: ProviderRegistry) => ({
  discoveredTools: registry.getCachedTools(),
  unavailableServers: registry.getUnavailableServers(),
});

/** Qué tarea se pide: la del `taskId` indicado o, si falta, la última retenida. */
export const requestedOrLatest = (tasks: TaskManager, requested: string | undefined): { readonly list: ReturnType<TaskManager['list']>; readonly id: string | undefined } => {
  const list = tasks.list();
  return { list, id: requested ?? list[list.length - 1]?.id };
};

// ───────────────────────── Órdenes sobre las tareas ─────────────────────────
