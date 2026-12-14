/**
 * JARVIS Core — API HTTP de las tareas (`/api/jarvis/*`). El contrato para quien la consume está en `docs/api/JARVIS_API.md`.
 *
 * El router solo valida la entrada y traduce: toda la lógica vive en `TaskManager`. Las respuestas de error son siempre
 * `{ error: string }`: 400 entrada inválida, 404 tarea inexistente, 409 la tarea no espera eso.
 */

import express from 'express';
import { limitValues } from '../core/engine/shared/limits.ts';
import { MAX_ACTIVE_TASKS, MAX_SSE_CLIENTS } from '../core/types/limits.ts';
import { ConfigManager } from "../core/config/manager.ts";
import { FILE_ONLY_KEYS, LAUNCH_ONLY_KEYS, type JarvisConfig, type StdioServerConfig } from "../core/config/schema.ts";
import { getUserEnvironment } from '../core/environment.ts';
import { readTraceFile, TRACE_FILES } from '../core/trace/files.ts';
import type { TraceFile } from '../core/trace/files.ts';
import type { ControlResult } from "../core/tasks/types.ts";
import type { TaskManager } from "../core/tasks/manager.ts";
import type { ProviderRegistry } from '../core/tools/registry.ts';
import { TASK_MODES } from '../core/ctx/index.ts';
import { streamSpeech } from '../voice/tts.ts';
import { telegramConfigFromEnv } from '../telegram/config.ts';
import { TIMEOUT_DEFAULTS } from '../core/timeouts.ts';
import type { VoiceConfig } from '../voice/tts.ts';
import type { TaskMode } from '../core/ctx/index.ts';
import type { SessionManager } from '../core/session/session.ts';
import type { MemoryStore } from '../memory/index.ts';
import type { RoutineStore } from '../core/routines/index.ts';
import { secretFinding } from '../core/policy/egress.ts';
import { CHANNELS } from '../core/session/types.ts';
import type { Channel } from '../core/session/types.ts';

/** Texto no vacío (recortado) o `undefined`. */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isMode(value: unknown): value is TaskMode {
  return typeof value === 'string' && (TASK_MODES as readonly string[]).includes(value);
}

/**
 * Quita de un parche lo que solo se edita en el archivo: los campos que definen el proceso de un servidor MCP (`LAUNCH_ONLY_KEYS`) y las
 * carpetas donde Jarvis escribe y borra (`FILE_ONLY_KEYS`).
 */
export function withoutLaunchFields(body: Record<string, unknown>): Record<string, unknown> {
  const patch = { ...body };
  for (const key of FILE_ONLY_KEYS) {
    if (!(key in patch)) continue;
    delete patch[key];
    console.warn(`[Config] se ignora '${key}' (solo se cambia en jarvis-config.json).`);
  }
  for (const server of ['freeSearchMcp']) {
    const value = patch[server];
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    const rest = { ...(value as Record<string, unknown>) };
    const ignored = LAUNCH_ONLY_KEYS.filter((key) => key in rest);
    for (const key of ignored) delete rest[key];
    if (ignored.length > 0) console.warn(`[Config] '${server}': se ignoran ${ignored.join(', ')} (solo se cambian en jarvis-config.json).`);
    patch[server] = rest;
  }
  return patch;
}

function omitServerEnv(server: StdioServerConfig): StdioServerConfig {
  const { env: _env, ...rest } = server;
  return rest;
}

/**
 * Quita `env` de los servidores MCP antes de enviar la configuración por HTTP (`GET/POST /config`): evita exponer variables
 * de entorno o credenciales configuradas para subprocesos. La UI no lee `env`, y `POST /config` lo conserva en disco vía `withoutLaunchFields`.
 */
export function sanitizeConfigForHttp(config: JarvisConfig): JarvisConfig {
  return {
    ...config,
    freeSearchMcp: omitServerEnv(config.freeSearchMcp),
  };
}

/**
 * Manejador de errores de `/api` y `/mcp`: traduce errores de `express.json()` (`entity.too.large` -> 413,
 * JSON malformado -> 400) en lugar de devolver 500.
 */
export const apiErrorHandler: express.ErrorRequestHandler = (err, _req, res, _next) => {
  const type = typeof err === 'object' && err !== null && 'type' in err ? (err as { type?: unknown }).type : undefined;
  if (type === 'entity.too.large') {
    return void res.status(413).json({ error: 'El cuerpo JSON supera el límite permitido.' });
  }
  if (err instanceof SyntaxError || type === 'entity.parse.failed') {
    return void res.status(400).json({ error: 'JSON inválido en el cuerpo de la petición.' });
  }
  console.error('[API Error]', err);
  res.status(500).json({ error: err instanceof Error && err.message ? err.message : 'Error interno en API' });
};

/** Bytes que un cliente SSE puede tener pendientes de leer antes de que se lo desconecte. */
const SSE_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** Tope del texto que se sintetiza en un request (una respuesta final larga ya es mucho audio). */
const TTS_MAX_CHARS = 20000;

const messageOf = (err: unknown, fallback: string): string => (err instanceof Error ? err.message : fallback);

/** El catálogo de herramientas que ven la interfaz y el evento inicial de SSE (cacheado: no bloquea en `discoverAll`). */
const catalogOf = (registry: ProviderRegistry) => ({
  discoveredTools: registry.getCachedTools(),
  unavailableServers: registry.getUnavailableServers(),
});

/** Qué tarea se pide: la del `taskId` indicado o, si falta, la última retenida. */
const requestedOrLatest = (tasks: TaskManager, requested: string | undefined): { readonly list: ReturnType<TaskManager['list']>; readonly id: string | undefined } => {
  const list = tasks.list();
  return { list, id: requested ?? list[list.length - 1]?.id };
};

// ───────────────────────── Órdenes sobre las tareas ─────────────────────────

/** Iniciar, cancelar y responder lo que la tarea espera (lista de pendientes, aprobación, pregunta). */
function registerTaskCommands(router: express.Router, tasks: TaskManager): void {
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

/** Turnos de la sesión que devuelve `GET /session` (los más recientes). */
const SESSION_TURNS_MAX = 100;

const channelOf = (value: unknown): Channel | undefined => (typeof value === 'string' && (CHANNELS as readonly string[]).includes(value) ? (value as Channel) : undefined);

/**
 * La entrada única de mensajes: todo canal escribe a `POST /message` y la sesión decide (respuesta, nota, estado, charla, cola o tarea nueva). `POST /message/clarify`
 * resuelve una duda del enrutador; `POST /session/resume`, la oferta de seguir una tarea cortada por un reinicio.
 */
function registerSession(router: express.Router, session: SessionManager): void {
  router.post('/message', async (req, res) => {
    const message = text(req.body?.message);
    if (!message) return void res.status(400).json({ error: 'Mensaje requerido.' });
    const mode = req.body?.mode;
    if (mode !== undefined && !isMode(mode)) return void res.status(400).json({ error: `Modo inválido; use ${TASK_MODES.join(' o ')}.` });
    const channel = req.body?.channel === undefined ? 'api' : channelOf(req.body.channel);
    if (!channel) return void res.status(400).json({ error: `Canal inválido; use ${CHANNELS.join(', ')}.` });
    try {
      res.json(await session.message(message, channel, mode));
    } catch (err: unknown) {
      res.status(500).json({ error: messageOf(err, 'Error al procesar el mensaje.') });
    }
  });

  router.post('/message/clarify', async (req, res) => {
    const id = text(req.body?.id);
    const choice = req.body?.choice;
    if (!id || (choice !== 'task' && choice !== 'new')) return void res.status(400).json({ error: "Se requieren id y choice ('task' o 'new')." });
    const reply = await session.resolveClarify(id, choice);
    if (reply === null) return void res.status(409).json({ error: 'Esa duda ya no está abierta.' });
    res.json(reply);
  });

  router.post('/session/resume', (req, res) => {
    const id = text(req.body?.id);
    const choice = req.body?.choice;
    if (!id || (choice !== 'redo' && choice !== 'skip' && choice !== 'no')) return void res.status(400).json({ error: "Se requieren id y choice ('redo', 'skip' o 'no')." });
    const reply = session.resolveOffer(id, choice, channelOf(req.body?.channel) ?? 'api');
    if (reply === null) return void res.status(409).json({ error: 'Esa oferta ya no está abierta.' });
    res.json(reply);
  });

  router.get('/session', (_req, res) => {
    const data = session.snapshot;
    res.json({ id: data.id, active: data.active, queue: data.queue, clarify: data.clarify, offer: data.offer, pending: data.pending, turns: data.turns.slice(-SESSION_TURNS_MAX) });
  });

  // Una oferta de guardar (hecho o rutina): `save` (con `key`/`value` corregidos, o `trigger`/`name` de la rutina) o `discard`. 422 si no se pudo guardar (secreto, sin frase…): la oferta sigue abierta.
  router.post('/session/pending', (req, res) => {
    const id = text(req.body?.id);
    const choice = req.body?.choice;
    if (!id || (choice !== 'save' && choice !== 'discard')) return void res.status(400).json({ error: "Se requieren id y choice ('save' o 'discard')." });
    const result = session.resolvePending(id, {
      choice,
      ...(text(req.body?.key) ? { key: text(req.body.key) } : {}),
      ...(text(req.body?.value) ? { value: text(req.body.value) } : {}),
      ...(text(req.body?.trigger) ? { trigger: text(req.body.trigger) } : {}),
      ...(text(req.body?.name) ? { name: text(req.body.name) } : {}),
    });
    if (result === null) return void res.status(409).json({ error: 'Esa oferta ya no está abierta.' });
    if (!result.ok) return void res.status(422).json({ error: result.message });
    res.json({ ok: true, message: result.message });
  });
}

// ───────────────────────── Memoria y rutinas (doc de rediseño 06) ─────────────────────────

/** Hechos y rutinas: listar, guardar a mano y borrar. La memoria nunca la escribe una herramienta: solo esta API, por pedido del usuario. */
function registerMemory(router: express.Router, stores: MemoryStores): void {
  const { memory, routines } = stores;
  router.get('/memory', (_req, res) => {
    res.json({ facts: memory.list() });
  });
  router.post('/memory', (req, res) => {
    const key = text(req.body?.key);
    const value = text(req.body?.value);
    if (!key || !value) return void res.status(400).json({ error: 'Se requieren key y value.' });
    const secret = secretFinding(`${key} ${value}`);
    if (secret) return void res.status(422).json({ error: `No se guarda: ${secret.reason}.` });
    const written = memory.upsert({ key, value, origin: 'manual' });
    if (!written.ok) return void res.status(422).json({ error: written.reason });
    res.json({ fact: written.fact, replaced: written.replaced });
  });
  router.post('/memory/delete', (req, res) => {
    const key = text(req.body?.key);
    if (!key) return void res.status(400).json({ error: 'Se requiere key.' });
    if (!memory.remove(key)) return void res.status(404).json({ error: 'No hay un hecho con esa clave.' });
    res.json({ ok: true });
  });
  router.get('/routines', (_req, res) => {
    res.json({ routines: routines.list() });
  });
  router.post('/routines', (req, res) => {
    const name = text(req.body?.name);
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    if (!name) return void res.status(400).json({ error: 'Se requiere name.' });
    const saved = routines.save({ name, triggers: strings(req.body?.triggers), items: strings(req.body?.items) });
    if (!saved.ok) return void res.status(422).json({ error: saved.reason });
    res.json({ routine: saved.routine });
  });
  router.post('/routines/delete', (req, res) => {
    const name = text(req.body?.name);
    if (!name) return void res.status(400).json({ error: 'Se requiere name.' });
    if (!routines.remove(name)) return void res.status(404).json({ error: 'No hay una rutina con ese nombre.' });
    res.json({ ok: true });
  });
}

export interface MemoryStores {
  readonly memory: MemoryStore;
  readonly routines: RoutineStore;
}

// ───────────────────────── Lecturas para la interfaz ─────────────────────────

/** Estado, tarea individual, refs, traza, entorno y topes: solo lectura, sin efecto en el motor. */
function registerReads(router: express.Router, tasks: TaskManager, registry: ProviderRegistry): void {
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

/** Evento inicial `snapshot` seguido de los eventos de tarea, todos con `id:` y `data:`. */
function registerEvents(router: express.Router, tasks: TaskManager, registry: ProviderRegistry, getSseKeepAliveMs: () => number, session: SessionManager | null): void {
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
function waitForDrain(res: express.Response): Promise<void> {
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

/** `{ text }` -> audio PCM 16-bit, mono, 24 kHz, en streaming (`audio/L16`). Sin voz configurada responde 503. */
function registerSpeech(router: express.Router, getVoice: () => VoiceConfig | null): void {
  router.post('/tts', async (req, res) => {
    const input = text(req.body?.text);
    if (!input) return void res.status(400).json({ error: 'Se requiere text.' });
    if (input.length > TTS_MAX_CHARS) return void res.status(400).json({ error: `text supera ${TTS_MAX_CHARS} caracteres.` });
    const voice = getVoice();
    if (!voice) return void res.status(503).json({ error: 'La voz está desactivada (voiceEnabled).' });

    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const stream = streamSpeech(input, voice, abort.signal);
      // Se espera el primer fragmento antes de las cabeceras: si el servidor TTS falla, el cliente recibe un error y no un audio vacío.
      let next = await stream.next();
      if (next.done) return void res.status(422).json({ error: 'No hay texto que sintetizar.' });
      res.setHeader('Content-Type', 'audio/L16;rate=24000;channels=1');
      res.setHeader('Cache-Control', 'no-store');
      while (!next.done && !abort.signal.aborted) {
        if (!res.write(next.value)) await waitForDrain(res);
        next = await stream.next();
      }
      res.end();
    } catch (err: unknown) {
      if (abort.signal.aborted) return;
      // `fetch failed` esconde la causa real (ECONNREFUSED, timeout…) en `cause`.
      const cause = err instanceof Error && err.cause instanceof Error ? ` (${(err.cause as NodeJS.ErrnoException).code ?? err.cause.message})` : '';
      console.warn(`[TTS] ${messageOf(err, String(err))}${cause}: ${voice.baseUrl}`);
      if (!res.headersSent) res.status(502).json({ error: 'No se pudo conectar con el servidor de voz (voiceUrl). ¿Está corriendo scripts/phonon_server.py?' });
      else res.destroy();
    }
  });
}

// ───────────────────────── Catálogo y configuración ─────────────────────────

function registerDiscoveryAndConfig(router: express.Router, registry: ProviderRegistry): void {
  // Refrescar el catálogo de herramientas.
  router.post('/refresh-discovery', async (_req, res) => {
    try {
      const tools = await registry.discoverAll(true);
      res.json({ tools, unavailableServers: registry.getUnavailableServers() });
    } catch (err: unknown) {
      res.json({ tools: {}, error: messageOf(err, 'Error al refrescar el catálogo.') });
    }
  });

  // Configuración de los endpoints externos.
  router.get('/config', (_req, res) => {
    res.json({ ...sanitizeConfigForHttp(ConfigManager.getConfig()), telegramAvailable: telegramConfigFromEnv(process.env, 0).config !== null });
  });
  router.post('/config', (req, res) => {
    if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
      return void res.status(400).json({ error: 'Se requiere un objeto JSON con las claves a cambiar.' });
    }
    res.json(sanitizeConfigForHttp(ConfigManager.updateConfig(withoutLaunchFields(req.body) as Parameters<typeof ConfigManager.updateConfig>[0])));
  });
}

/**
 * `session`: la sesión (doc 05); sin ella no hay `POST /message` (pruebas que solo usan la API de tareas).
 * `getVoice`: la configuración de voz vigente (se lee en cada request) o `null` si está apagada. Sin ella `POST /tts` responde 503.
 */
export function createJarvisRouter(
  tasks: TaskManager,
  registry: ProviderRegistry,
  getVoice: () => VoiceConfig | null = () => null,
  getSseKeepAliveMs: () => number = () => TIMEOUT_DEFAULTS.sseKeepAliveMs,
  session: SessionManager | null = null,
  stores: MemoryStores | null = null,
): express.Router {
  const router = express.Router();
  registerTaskCommands(router, tasks);
  if (session !== null) registerSession(router, session);
  if (stores !== null) registerMemory(router, stores);
  registerReads(router, tasks, registry);
  registerEvents(router, tasks, registry, getSseKeepAliveMs, session);
  registerSpeech(router, getVoice);
  registerDiscoveryAndConfig(router, registry);
  return router;
}
