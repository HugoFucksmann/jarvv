/**
 * JARVIS Core — Proyección de una tarea a lo que ve el exterior (`TaskSummary`, `TaskDto`). Funciones puras sobre el contexto.
 */

import type { TaskContext } from "../ctx/index.ts";
import type { Waiting } from "../types/waiting.ts";
import type { TaskDto, TaskEntry, TaskSummary } from "./types.ts";

export function summaryOf(ctx: TaskContext, waiting: Waiting | null): TaskSummary {
  return {
    id: ctx.task.id,
    mode: ctx.task.mode,
    request: ctx.task.request,
    state: ctx.task.state,
    stopReason: ctx.task.stopReason,
    startedAt: ctx.task.startedAt,
    n: ctx.n,
    waiting: waiting?.kind ?? null,
  };
}

export function toDto({ ctx, runtime }: TaskEntry): TaskDto {
  return { ...ctx.snapshot(), n: ctx.n, waiting: runtime.waiting, paused: runtime.paused };
}

/** Estado de una tarea que ya no corre (se reconstruyó desde su log): sin espera ni pausa. */
export function closedDto(ctx: TaskContext): TaskDto {
  return { ...ctx.snapshot(), n: ctx.n, waiting: null, paused: null };
}
