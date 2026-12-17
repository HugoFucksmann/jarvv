/** Lecturas: estado, deshacer, tareas, referencias, trazas, entorno y límites. */

import type express from "express";
import { limitValues } from "../../core/engine/shared/limits.ts";
import { ConfigManager } from "../../core/config/manager.ts";
import { getUserEnvironment } from "../../core/environment.ts";
import { readTraceFile, TRACE_FILES } from "../../core/trace/files.ts";
import type { TraceFile } from "../../core/trace/files.ts";
import type { TaskManager } from "../../core/tasks/manager.ts";
import type { ProviderRegistry } from "../../core/tools/registry.ts";
import { text, messageOf, catalogOf, requestedOrLatest } from "./shared.ts";

/** Estado, tarea individual, refs, traza, entorno y topes: solo lectura, sin efecto en el motor. */
export function registerReads(router: express.Router, tasks: TaskManager, registry: ProviderRegistry): void {
  // Estado: la tarea pedida (o la última), el listado y el catálogo de herramientas cacheado (sin bloquear en discoverAll).
  router.get('/state', (req, res) => {
    try {
      const { list, id } = requestedOrLatest(tasks, text(req.query.taskId));
      res.json({ task: id ? tasks.get(id) : null, tasks: list, ...catalogOf(registry) });
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al consultar el estado.') });
    }
  });

  // Diario de deshacer (doc de rediseño 07 §7): qué se puede revertir de una tarea (o las entradas elegidas), con los conflictos, y revertirlo. Deshacer también es escribir:
  // la interfaz muestra la vista previa y pide UNA confirmación por lote antes del POST.
  const undoFilter = (source: Record<string, unknown>): { taskId?: string; ids?: string[] } => {
    const taskId = text(source.taskId);
    const ids = Array.isArray(source.ids) ? source.ids.filter((x): x is string => typeof x === 'string') : typeof source.ids === 'string' ? source.ids.split(',') : undefined;
    return { ...(taskId ? { taskId } : {}), ...(ids && ids.length > 0 ? { ids } : {}) };
  };
  router.get('/undo', (req, res) => {
    try {
      const filter = undoFilter(req.query as Record<string, unknown>);
      if (filter.taskId === undefined && filter.ids === undefined) return void res.status(400).json({ error: 'Falta taskId o ids.' });
      res.json({ entries: tasks.undoPreview(filter) });
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al consultar el diario.') });
    }
  });
  router.post('/undo', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const filter = undoFilter(body);
      if (filter.taskId === undefined && filter.ids === undefined) return void res.status(400).json({ error: 'Falta taskId o ids.' });
      res.json({ results: await tasks.undo(filter, body.force === true) });
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al deshacer.') });
    }
  });

  // Estado completo de una tarea individual (liviano: sin listado global ni catálogo de herramientas).
  router.get('/tasks/:taskId', (req, res) => {
    try {
      const task = tasks.get(req.params.taskId);
      if (!task) return void res.status(404).json({ error: 'Tarea no encontrada.' });
      res.json(task);
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al consultar la tarea.') });
    }
  });

  // Texto completo de una ref de la tarea (`calls[].ref`): `text/plain`.
  router.get('/tasks/:taskId/refs/:refId', async (req, res) => {
    let result: Awaited<ReturnType<TaskManager['readRef']>>;
    try {
      result = await tasks.readRef(req.params.taskId, req.params.refId);
    } catch (err: unknown) {
      return void res.status(500).json({ error: messageOf(err, 'Error al leer la referencia.') });
    }
    if (result === 'unknown_task') return void res.status(404).json({ error: 'Tarea no encontrada.' });
    if (result === 'unknown_ref') return void res.status(404).json({ error: 'Referencia no encontrada.' });
    if (result === 'unavailable') return void res.status(404).json({ error: 'El resultado guardado ya no está disponible.' });
    res.type('text/plain').send(result.text);
  });

  // Traza de una tarea terminada: `?format=summary` (Markdown, por defecto), `json` (liviana) o `full` (con entradas y salidas crudas).
  router.get('/tasks/:taskId/trace', (req, res) => {
    const format = text(req.query.format) ?? 'summary';
    if (!Object.hasOwn(TRACE_FILES, format)) return void res.status(400).json({ error: `format inválido; use ${Object.keys(TRACE_FILES).join(' o ')}.` });
    const body = readTraceFile(ConfigManager.getConfig().traceDir, req.params.taskId, format as TraceFile);
    if (body === null) return void res.status(404).json({ error: 'No hay traza para esa tarea (sigue en curso o la traza está desactivada).' });
    res.type(format === 'summary' ? 'text/markdown' : 'application/json').send(body);
  });

  // Datos de esta PC (sistema operativo y carpetas del usuario) y la hora del servidor.
  router.get('/environment', async (_req, res) => {
    try {
      res.json({ ...(await getUserEnvironment()), now: new Date().toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al consultar el entorno.') });
    }
  });

  // Topes del motor, para mostrar el progreso (paso 3 de 20, llamada 2 de 6).
  router.get('/limits', (_req, res) => {
    res.json(limitValues());
  });
}

// ───────────────────────── Eventos en tiempo real (SSE) ─────────────────────────
