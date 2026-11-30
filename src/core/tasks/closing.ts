/**
 * JARVIS Core — Cierre forzado de una tarea que no terminó por su flujo normal: el servidor se reinició con ella abierta (`restart`) o `runTask`
 * falló por un defecto de programación (`unrecoverable`). Ninguna tarea puede quedar abierta ni sin respuesta.
 */

import { terminalStateFor } from "../ctx/index.ts";
import type { Op, TaskContext } from "../ctx/index.ts";
import { windowOptions } from "../engine/shared/decisionInputs.ts";
import { renderFallback } from "../render/index.ts";
import { errorMessage } from "../utils.ts";

export const RESTART_RESULT_TEXT = "El servidor se reinició mientras la tarea corría";

/**
 * Corre `close` y, si falla, la reintenta una vez: cuando el fallo fue la escritura del log, su escritor se apagó (`guardedLogWriter`) y el segundo intento
 * cierra la tarea solo en memoria; sin él, una tarea cuyo log no se puede escribir quedaba `running` para siempre y ocupaba un cupo de tareas activas.
 */
function closeWithRetry(taskId: string, what: string, close: () => void): void {
  try {
    try {
      close();
    } catch (first) {
      console.error(`[Tasks] primer intento de cerrar '${taskId}' ${what} falló:`, errorMessage(first));
      close();
    }
  } catch (error) {
    console.error(`[Tasks] no se pudo cerrar '${taskId}' ${what}:`, errorMessage(error));
  }
}

/** Tarea que estaba abierta al apagarse el servidor: nunca se reanuda; se cierra con `restart` y una respuesta fija. */
export function closeOnRestart(ctx: TaskContext): void {
  closeWithRetry(ctx.task.id, "tras reinicio", () => {
    if (!ctx.isClosed()) {
      const ops: Op[] = [];
      for (const step of ctx.find("steps", { state: "running" })) {
        ops.push({ op: "update", target: step.id, value: { state: "failed" } });
      }
      const calls = ctx.find("calls", {});
      ops.push({ op: "finish", target: "task", value: { state: terminalStateFor("restart", calls), stopReason: "restart" } });
      ctx.apply(ops, { reason: "restart" });
    }
    if (ctx.result === null) {
      ctx.apply({ op: "set", target: "result", value: { text: RESTART_RESULT_TEXT, origin: "fallback" } }, { reason: "restart" });
    }
  });
}

/** Defecto de programación en `runTask`: se cierra con `unrecoverable` y la respuesta de respaldo. */
export function closeOnDefect(ctx: TaskContext): void {
  closeWithRetry(ctx.task.id, "tras el error", () => {
    if (!ctx.isClosed()) {
      const calls = ctx.find("calls", {});
      ctx.apply({ op: "finish", target: "task", value: { state: terminalStateFor("unrecoverable", calls), stopReason: "unrecoverable" } });
    }
    if (ctx.result === null) {
      ctx.apply({ op: "set", target: "result", value: { text: renderFallback(ctx.view.forFallback(windowOptions())).text, origin: "fallback" } });
    }
  });
}
