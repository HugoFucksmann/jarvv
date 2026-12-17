/** Qué hace la interfaz con cada mensaje SSE del backend. */

import type { Dispatch, SetStateAction } from "react";
import type { PendingOfferDto, SseMessage, StateResponse, TaskDto, TaskSummary } from "../../types/api.ts";
import { applyOpsToSummary, applyTaskOps } from "../../utils/applyTaskOps.ts";
import { offerText, upsertSummary, type SessionNotice } from "./helpers.ts";
import type { ViewRefs } from "./helpers.ts";

export interface SseContext {
  readonly refs: ViewRefs;
  readonly setTask: Dispatch<SetStateAction<TaskDto | null>>;
  readonly setTasks: Dispatch<SetStateAction<TaskSummary[]>>;
  readonly setSessionNotice: Dispatch<SetStateAction<SessionNotice | null>>;
  readonly setPendingOffers: Dispatch<SetStateAction<PendingOfferDto[]>>;
  readonly applySnapshot: (data: StateResponse) => void;
  /** Pide la tarea completa de inmediato. */
  readonly refreshTask: (taskId: string) => void;
  /** Pide la tarea completa tras una pausa corta (junta varios avisos seguidos). */
  readonly scheduleTaskRefresh: (taskId: string) => void;
}

/** Reemplaza la tarea que se ve, si es `taskId`, con lo que devuelve `update`. */
function updateViewedTask(ctx: SseContext, taskId: string, update: (current: TaskDto) => TaskDto): void {
  const current = ctx.refs.task.current;
  if (current && current.task.id === taskId) {
    const next = update(current);
    ctx.refs.task.current = next;
    ctx.setTask(next);
  }
}

export function handleSseMessage(data: SseMessage, ctx: SseContext): void {
  const { refs } = ctx;

  if (data.type === "snapshot") {
    refs.stateReqSeq.current++;
    ctx.applySnapshot(data);
    return;
  }

  if (data.type === "session_offer") {
    ctx.setSessionNotice(data.offer ? { text: offerText(data.offer), offer: data.offer } : (prev) => (prev?.offer ? null : prev));
    return;
  }

  // Una tarea que la sesión lanzó desde la interfaz (también un pedido que esperaba en la cola): pasa a ser la que se ve.
  if (data.type === "session_task") {
    if (data.channel === "ui" && refs.activeTaskId.current !== data.taskId) {
      refs.activeTaskId.current = data.taskId;
      refs.userClearedView.current = false;
      ctx.refreshTask(data.taskId);
    }
    return;
  }

  if (data.type === "session_turn") return;

  if (data.type === "session_pending") {
    const { offer, done } = data;
    ctx.setPendingOffers((prev) => {
      const rest = prev.filter((o) => o.id !== done && o.id !== offer?.id);
      return offer ? [...rest, offer] : rest;
    });
    return;
  }

  if (data.type === "created") {
    ctx.setTasks((prev) => upsertSummary(prev, data.summary));
    if (!refs.activeTaskId.current && !refs.userClearedView.current) {
      ctx.refreshTask(data.taskId);
    }
    return;
  }

  if (data.type === "change") {
    ctx.setTasks((prev) => prev.map((item) => (item.id === data.taskId ? applyOpsToSummary(item, data.n, data.ops) : item)));
    const current = refs.task.current;
    if (current && current.task.id === data.taskId) {
      if (data.n === current.n + 1) {
        const next = applyTaskOps(current, data.n, data.ops);
        refs.task.current = next;
        ctx.setTask(next);
      } else if (data.n > current.n + 1) {
        ctx.scheduleTaskRefresh(data.taskId);
      }
    }
    return;
  }

  if (data.type === "waiting") {
    ctx.setTasks((prev) => prev.map((item) => (item.id === data.taskId ? { ...item, waiting: data.waiting?.kind ?? null } : item)));
    updateViewedTask(ctx, data.taskId, (current) => ({ ...current, waiting: data.waiting }));
    return;
  }

  if (data.type === "paused") {
    updateViewedTask(ctx, data.taskId, (current) => ({ ...current, paused: data.paused }));
  }
}
