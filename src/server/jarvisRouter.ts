/**
 * JARVIS Core — API HTTP de las tareas (`/api/jarvis/*`). El contrato para quien la consume está en `docs/api/JARVIS_API.md`.
 *
 * El router solo valida la entrada y traduce: toda la lógica vive en `TaskManager`. Las respuestas de error son siempre
 * `{ error: string }`: 400 entrada inválida, 404 tarea inexistente, 409 la tarea no espera eso.
 */

import express from "express";
import type { TaskManager } from "../core/tasks/manager.ts";
import type { ProviderRegistry } from "../core/tools/registry.ts";
import { TIMEOUT_DEFAULTS } from "../core/timeouts.ts";
import type { VoiceConfig } from "../voice/tts.ts";
import type { SessionManager } from "../core/session/session.ts";
import { registerDiscoveryAndConfig } from "./routes/config.ts";
import { registerTaskCommands } from "./routes/tasks.ts";
import { registerSession } from "./routes/session.ts";
import { registerMemory } from "./routes/memory.ts";
import type { MemoryStores } from "./routes/memory.ts";
import { registerReads } from "./routes/reads.ts";
import { registerEvents } from "./routes/events.ts";
import { registerSpeech } from "./routes/speech.ts";
export type { MemoryStores } from "./routes/memory.ts";
export { withoutLaunchFields, sanitizeConfigForHttp } from "./routes/config.ts";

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
