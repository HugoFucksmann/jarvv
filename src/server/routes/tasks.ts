/** Órdenes sobre las tareas: iniciar, cancelar y responder lo que esperan. */

import type express from "express";
import { MAX_ACTIVE_TASKS } from "../../core/types/limits.ts";
import type { ControlResult } from "../../core/tasks/types.ts";
import type { TaskManager } from "../../core/tasks/manager.ts";
import { TASK_MODES } from "../../core/ctx/index.ts";
import { text, isMode, requestedOrLatest } from "./shared.ts";

/** Iniciar, cancelar y responder lo que la tarea espera (lista de pendientes, aprobación, pregunta). */
export function registerTaskCommands(router: express.Router, tasks: TaskManager): void {
  /** `taskId` del cuerpo o, si falta, la última tarea retenida (compatibilidad con clientes de una sola tarea). */
  const targetOf = (body: unknown): string | undefined => requestedOrLatest(tasks, text((body as { taskId?: unknown } | undefined)?.taskId)).id;

  const reply = (res: express.Response, result: ControlResult, notWaiting: string): void => {
    if (result === 'ok') res.json({ ok: true });
    else if (result === 'unknown_task') res.status(404).json({ error: 'Tarea no encontrada.' });
    else if (result === 'invalid_input') res.status(400).json({ error: 'La lista editada no tiene ningún ítem.' });
    else res.status(409).json({ error: notWaiting });
  };

  /**
   * Ejecuta una orden sobre la tarea indicada; 404 si no hay ninguna. `strict`: una decisión (aprobar, rechazar, confirmar o modificar un plan) exige `taskId`
   * y `waitId`: sin ellos se aplicaría a "la última tarea" y un cliente podría aprobar a ciegas lo que no vio. Cancelar y responder una pregunta conservan el atajo.
   */
  const control = (notWaiting: string, run: (taskId: string, body: Record<string, unknown>) => ControlResult, strict = false): express.RequestHandler =>
    (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      if (strict && (!text(body.taskId) || !text(body.waitId))) {
        return void res.status(400).json({ error: 'Se requieren taskId y waitId: la decisión debe indicar qué tarea y qué espera resuelve.' });
      }
      const taskId = targetOf(body);
      if (!taskId) return void res.status(404).json({ error: 'No hay ninguna tarea.' });
      reply(res, run(taskId, body), notWaiting);
    };

  // Iniciar una tarea. `mode`: 'reactive' (por defecto) o 'deliberative' (antes del primer paso pide revisar la lista de pendientes).
  router.post('/process', (req, res) => {
    const message = text(req.body?.message);
    if (!message) return void res.status(400).json({ error: 'Mensaje requerido.' });
    const mode = req.body?.mode ?? 'reactive';
    if (!isMode(mode)) return void res.status(400).json({ error: `Modo inválido; use ${TASK_MODES.join(' o ')}.` });
    if (tasks.activeCount() >= MAX_ACTIVE_TASKS) return void res.status(429).json({ error: `Hay ${MAX_ACTIVE_TASKS} tareas en curso; espere a que termine alguna o cancele una.` });
    res.json({ task: tasks.start(message, mode) });
  });

  // Cancelar. Sin `taskId`, la última tarea abierta.
  router.post('/cancel', (req, res) => {
    const explicit = text(req.body?.taskId);
    const taskId = explicit ?? [...tasks.list()].reverse().find((t) => t.state === 'running')?.id;
    if (!taskId) return void res.json({ ok: true }); // nada que cancelar
    const result = tasks.cancel(taskId);
    // Cancelar una tarea que ya terminó no es un error.
    if (result === 'not_waiting') return void res.json({ ok: true });
    reply(res, result, '');
  });

  // Lista de pendientes (deliberativo): confirmarla (con `items`, la lista que dejó el usuario al editarla), pedir cambios (el modelo la rehace con la instrucción) o rechazarla (cancela la tarea).
  const NOT_WAITING_LIST = 'La tarea no espera la revisión de la lista de pendientes.';
  router.post('/confirm-list', (req, res) => {
    const items: unknown = req.body?.items;
    if (items !== undefined && (!Array.isArray(items) || !items.every((item) => typeof item === 'string'))) {
      return void res.status(400).json({ error: 'items debe ser una lista de textos.' });
    }
    control(NOT_WAITING_LIST, (id, b) => tasks.approveList(id, text(b.waitId), items as string[] | undefined), true)(req, res, () => undefined);
  });
  router.post('/modify-list', (req, res) => {
    const feedback = text(req.body?.feedback);
    if (!feedback) return void res.status(400).json({ error: 'Se requiere feedback.' });
    control(NOT_WAITING_LIST, (id, b) => tasks.modifyList(id, feedback, text(b.waitId)), true)(req, res, () => undefined);
  });
  router.post('/reject-list', control(NOT_WAITING_LIST, (id, b) => tasks.rejectList(id, text(b.waitId)), true));

  // Mutación sensible: aprobar o rechazar (con una instrucción opcional en `reason`).
  const NOT_WAITING_APPROVAL = 'La tarea no espera la aprobación de una operación.';
  router.post('/approve', control(NOT_WAITING_APPROVAL, (id, b) => tasks.approveCall(id, text(b.waitId), b.remember === true), true));
  router.post('/deny', control(NOT_WAITING_APPROVAL, (id, b) => tasks.denyCall(id, text(b.reason), text(b.waitId)), true));

  // Responder la pregunta abierta de la tarea (`waitId` opcional por retrocompatibilidad; si se envía, debe coincidir con `question.id`).
  router.post('/user-answer', (req, res) => {
    const answer = text(req.body?.answer);
    if (!answer) return void res.status(400).json({ error: 'Se requiere una respuesta no vacía.' });
    control('La tarea no espera una respuesta.', (id, b) => tasks.answer(id, answer, text(b.waitId)))(req, res, () => undefined);
  });
}

// ───────────────────────── Sesión (doc de rediseño 05) ─────────────────────────
