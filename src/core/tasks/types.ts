/**
 * JARVIS Core — Tipos públicos de la fachada de tareas: lo que reciben el servidor HTTP, la UI y Telegram.
 */

import type { ContextData, NormalizedOp, StopReason, TaskContext, TaskMode, TaskState } from "../ctx/index.ts";
import type { TaskRuntime } from "../engine/shared/runtime.ts";
import type { TaskTraceRecorder } from "../trace/recorder.ts";
import type { ModelPause, Waiting } from "../types/waiting.ts";

/** Estado completo de una tarea: el snapshot del contexto, su versión y lo que espera del usuario. */
export interface TaskDto extends ContextData {
  /** Versión del contexto (`ctx.n`): los eventos `change` traen la suya, para detectar saltos. */
  n: number;
  waiting: Waiting | null;
  paused: ModelPause | null;
}

/** Fila de un listado. */
export interface TaskSummary {
  id: string;
  mode: TaskMode;
  request: string;
  state: TaskState;
  stopReason: StopReason | null;
  startedAt: number;
  n: number;
  waiting: Waiting["kind"] | null;
}

export type TaskEvent =
  | { readonly type: "created"; readonly taskId: string; readonly n: number; readonly summary: TaskSummary }
  | { readonly type: "change"; readonly taskId: string; readonly n: number; readonly at: number; readonly ops: readonly Readonly<NormalizedOp>[] }
  | { readonly type: "waiting"; readonly taskId: string; readonly waiting: Waiting | null }
  | { readonly type: "paused"; readonly taskId: string; readonly paused: ModelPause | null };

/** Resultado de una orden del usuario: el servidor lo traduce a HTTP (404, 409). */
/** `invalid_input`: la orden trae datos que no se pueden usar (una lista editada sin ningún ítem). */
export type ControlResult = "ok" | "unknown_task" | "not_waiting" | "invalid_input";

/** Una tarea viva en memoria: su contexto, su estado de ejecución y (si corre en esta sesión) el registrador de su traza. */
export interface TaskEntry {
  readonly ctx: TaskContext;
  readonly runtime: TaskRuntime;
  readonly recorder?: TaskTraceRecorder;
}
