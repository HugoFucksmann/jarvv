/**
 * JARVIS Core — Servidor Node.js full-stack y host del runtime.
 *
 * - El navegador (React) habla con JARVIS Core por HTTP en /api/jarvis/*.
 * - Las herramientas externas hablan con los endpoints de proveedores en /api/providers/*.
 * - JarvisCore corre solo en el backend Node.js.
 * - SIGINT/SIGTERM cierran los proveedores y sus árboles de procesos hijos.
 * - Es la raíz de composición: el único lugar que conoce las implementaciones concretas de los motores.
 */

import 'dotenv/config';
import { parse as parseDotenv } from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FreeSearchMCPServer } from './src/core/mcp/freeSearchMcp.ts';
import type { ToolProvider } from './src/core/tools/provider.ts';
import { ProviderRegistry } from './src/core/tools/registry.ts';
import { Decision20Engine } from './src/core/models/decision.ts';
import { DecisionCache } from './src/core/models/decisionCache.ts';
import { QwenEngine } from './src/core/models/qwen.ts';
import { TaskManager } from "./src/core/tasks/manager.ts";
import { SessionManager } from "./src/core/session/session.ts";
import { createEngineServices, historyFileOf, memoryFileOf, routinesFileOf, sessionDirOf } from './src/core/engine/shared/services.ts';
import { createJsonMemoryProvider, MemoryStore } from './src/memory/index.ts';
import { HistoryIndex } from './src/core/history/index.ts';
import { RoutineStore } from './src/core/routines/index.ts';
import { apiErrorHandler, createJarvisRouter } from './src/server/jarvisRouter.ts';
import { createProvidersRouter } from './src/server/providersRouter.ts';
import { getUserEnvironment } from './src/core/environment.ts';
import { ConfigManager } from "./src/core/config/manager.ts";
import type { ConfigSource } from "./src/core/config/schema.ts";
import { warmUpModels } from './src/core/models/warmup.ts';
import { startRetention } from './src/core/retention.ts';
import { SystemProvider } from './src/tools/system/systemProvider.ts';
import { FilesReadProvider } from './src/tools/files_read/filesReadProvider.ts';
import { FilesWriteProvider } from './src/tools/files_write/filesWriteProvider.ts';
import { MultimediaProvider } from './src/tools/multimedia/multimediaProvider.ts';
import { TerminalProvider } from './src/tools/terminal/terminalProvider.ts';
import { ClaudeCodeProvider } from './src/tools/agents/claudeCodeProvider.ts';
import { CompositeProvider } from './src/tools/composite.ts';
import { WebSearchProvider } from './src/tools/web/webSearchProvider.ts';
import { isLoopbackHost, localOnly, proxyHostAllowed } from './src/server/localOnly.ts';
import { startTelegram } from './src/telegram/bot.ts';
import { telegramConfigFromEnv } from './src/telegram/config.ts';
import type { VoiceConfig } from './src/voice/tts.ts';
import { createTtsSupervisor } from './src/voice/ttsProcess.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Variables que `dotenv/config` cargó de `.env` (las que tienen en el entorno el mismo valor que en el archivo): son de Jarvis, no del usuario, y los
 * comandos de `run_command` no las heredan. Sin `.env`, ninguna.
 */
function dotenvKeys(): string[] {
  try {
    const file = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(file)) return [];
    const parsed = parseDotenv(fs.readFileSync(file));
    return Object.keys(parsed).filter((key) => process.env[key] === parsed[key]);
  } catch {
    return [];
  }
}

/** Secretos de voz y Telegram: los comandos de `run_command` no los heredan aunque vengan del entorno y no de `.env`. */
const SECRET_KEYS = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'HF_TOKEN'];

/** La API local no tiene autenticación: por defecto solo se escucha en loopback. Para sandboxes con proxy (AI Studio Build) se define `ALLOW_PROXY_HOST=1`. */
function assertListenable(host: string): void {
  if (proxyHostAllowed() || isLoopbackHost(host)) return;
  throw new Error(
    `[Security] HOST='${host}' no es loopback (use 127.0.0.1, localhost o ::1). ` +
    'La API local no tiene autenticación; para un sandbox con proxy defina ALLOW_PROXY_HOST=1.',
  );
}

/**
 * Los servidores de herramientas: el MCP de búsqueda libre y los proveedores nativos (`src/tools/`), módulos en proceso que implementan la misma interfaz.
 * Los comandos de terminal no heredan los secretos que Jarvis cargó de `.env` .
 */
function buildServers(getConfig: ConfigSource, decisionEngine: Decision20Engine, history: HistoryIndex): Record<string, ToolProvider> {
  return {
    free_search: new FreeSearchMCPServer(getConfig),
    jarvis_files_read: new FilesReadProvider({
      allowedDirectories: () => getConfig().allowedDirectories,
      environment: getUserEnvironment,
      history: (query) => history.search(query),
    }),
    jarvis_files_write: new FilesWriteProvider({
      allowedDirectories: () => getConfig().allowedDirectories,
      environment: getUserEnvironment,
    }),
    jarvis_multimedia: new MultimediaProvider(),
    // La ruta `terminal` ofrece `run_command` y las herramientas de sistema (informes de la PC, procesos, ajustes, energía, abrir en pantalla, portapapeles): un solo servidor para el motor.
    jarvis_terminal: new CompositeProvider('jarvis_terminal', '1.0.0', [
      new TerminalProvider({
        envRemove: [...dotenvKeys(), ...SECRET_KEYS],
        allowedDirectories: () => getConfig().allowedDirectories,
        waitSec: () => ({ default: getConfig().runCommandDefaultWaitSec, max: getConfig().runCommandMaxWaitSec }),
      }),
      new SystemProvider({
        allowedDirectories: () => getConfig().allowedDirectories,
        environment: getUserEnvironment,
        selfPid: process.pid,
        parentPid: process.ppid,
      }),
    ]),
    // El 2B de las decisiones puntúa los fragmentos de `web_search` solo si la configuración lo enciende (se lee en cada llamada).
    jarvis_web: new WebSearchProvider({
      allowedDirectories: () => getConfig().allowedDirectories,
      environment: getUserEnvironment,
      judge: () => (getConfig().webSearchUseJudge ? decisionEngine : undefined),
      judgeTimeoutMs: () => getConfig().webJudgeTimeoutMs,
    }),
    // Delegación a Claude Code (ruta `agents`): solo con `claudeCodeEnabled` y el comando instalado. Sin los secretos de Jarvis; nunca en su proyecto ni en sus datos.
    jarvis_agents: new ClaudeCodeProvider({
      enabled: () => getConfig().claudeCodeEnabled,
      envRemove: [...dotenvKeys(), ...SECRET_KEYS],
      allowedDirectories: () => getConfig().allowedDirectories,
      protectedDirs: () => [process.cwd(), path.resolve(getConfig().refsDir)],
    }),
  };
}

interface ShutdownDeps {
  readonly servers: Record<string, ToolProvider>;
  readonly tasks: TaskManager;
  readonly getConfig: ConfigSource;
  /** Los apagadores que dependen de lo que se haya arrancado (retención, Telegram): se consultan al cerrar. */
  readonly stoppers: () => ReadonlyArray<(() => void) | undefined>;
}

/** SIGINT/SIGTERM: cancela las tareas, espera sus cierres y apaga los servidores y sus procesos hijos. Un segundo aviso no repite el cierre. */
function installGracefulShutdown({ servers, tasks, getConfig, stoppers }: ShutdownDeps): void {
  let isShuttingDown = false;
  const cleanShutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    // Si algún proveedor no cierra, un segundo Ctrl+C no haría nada (isShuttingDown): salida forzada.
    setTimeout(() => {
      console.warn('[Host] El cierre excedió 5 s; saliendo de forma forzada.');
      process.exit(1);
    }, 5000).unref();
    console.log(`\n[Host] Señal ${signal} recibida. Finalizando proveedores y procesos hijos...`);
    for (const stop of stoppers()) stop?.();
    tasks.cancelAll();
    // Cada tarea cancelada cierra sus procesos en segundo plano (necesita los servidores vivos) y escribe su traza: se espera un momento.
    await tasks.drain(getConfig().shutdownDrainMs);

    // En paralelo: un servidor colgado no consume el plazo de los demás.
    const results = await Promise.allSettled(Object.values(servers).map((server) => server.close?.()));
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        console.warn(`[Host] Error cerrando servidor '${Object.keys(servers)[i]}':`, result.reason);
      }
    });

    console.log('[Host] Todos los subprocesos han finalizado limpiamente.');
    process.exit(0);
  };

  process.on('SIGINT', () => cleanShutdown('SIGINT'));
  process.on('SIGTERM', () => cleanShutdown('SIGTERM'));
}

/** La interfaz: en desarrollo, el middleware de Vite; en producción, lo compilado en `dist/`. */
async function mountFrontend(app: express.Express): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
    return;
  }

  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'custom',
  });

  app.use(vite.middlewares);

  // Fallback: index.html de Vite para cualquier otra ruta
  app.use('*', async (req, res, next) => {
    try {
      // `/launcher` es la ventana flotante (entrada propia de Vite); cualquier otra ruta es el dashboard.
      const page = /^\/launcher(\.html)?\/?(\?|$)/.test(req.originalUrl) ? 'launcher.html' : 'index.html';
      const template = fs.readFileSync(path.resolve(__dirname, page), 'utf-8');
      const html = await vite.transformIndexHtml(req.originalUrl, template);
      res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
    } catch (e: unknown) {
      if (e instanceof Error) vite.ssrFixStacktrace(e);
      next(e);
    }
  });
}

async function main() {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '127.0.0.1';
  assertListenable(HOST);

  const app = express();
  app.use(express.json({ limit: '256kb' }));
  app.use(localOnly());

  const getConfig: ConfigSource = () => ConfigManager.getConfig();

  const decisionEngine = new Decision20Engine(getConfig, undefined, new DecisionCache());
  // Memoria (doc 06): hechos confirmados, rutinas e historial de tareas, junto a los datos de Jarvis.
  const memoryStore = new MemoryStore(memoryFileOf(getConfig()));
  const routines = new RoutineStore(routinesFileOf(getConfig()));
  const history = new HistoryIndex(historyFileOf(getConfig()));
  const servers = buildServers(getConfig, decisionEngine, history);
  const providerRegistry = new ProviderRegistry(servers);
  const llm = new QwenEngine(getConfig);

  // La memoria de hechos del usuario (`data/memory.json`) la elige esta raíz de composición; el motor solo recibe el puerto (`MemoryProvider`).
  const services = createEngineServices(getConfig, { memoryProvider: createJsonMemoryProvider(memoryFileOf(getConfig()), memoryStore) });
  const tasks = new TaskManager({ decision: decisionEngine, registry: providerRegistry, llm }, getConfig, services);
  // La sesión (doc 05): la entrada única de mensajes de todos los canales. Su log vive junto a la carpeta de tareas.
  const session = new SessionManager({ tasks, decision: decisionEngine, llm, dir: sessionDirOf(getConfig()), memory: memoryStore, routines, history });

  // Limpieza por antigüedad de las refs y las trazas (`retentionDays`): al arrancar y cada 6 horas.
  const stopRetention = startRetention(getConfig, () => tasks.taskIds());

  // Voz: la configuración se lee en cada uso (se cambia en caliente desde la interfaz). `ui`: ¿la interfaz lee las respuestas?; `telegram`: ¿notas de voz?
  const voiceFor = (target: 'ui' | 'telegram'): VoiceConfig | null => {
    const cfg = getConfig();
    if (!(target === 'ui' ? cfg.voiceEnabled : cfg.telegramVoice)) return null;
    return { voice: cfg.voiceName, baseUrl: cfg.voiceUrl };
  };

  // El servidor de voz (Python) sigue a los interruptores de voz: se levanta al encenderlos y se cierra al apagarlos.
  const tts = createTtsSupervisor(__dirname, getConfig);
  void tts.sync();
  ConfigManager.onChange(({ prev, next }) => {
    if (prev.voiceEnabled !== next.voiceEnabled || prev.telegramVoice !== next.telegramVoice) void tts.sync();
  });

  let stopTelegram: (() => void) | undefined;
  installGracefulShutdown({ servers, tasks, getConfig, stoppers: () => [stopRetention, stopTelegram, tts.stop] });

  app.use('/api/jarvis', createJarvisRouter(tasks, providerRegistry, () => voiceFor('ui'), () => getConfig().sseKeepAliveMs, session, { memory: memoryStore, routines }));
  app.use('/api/providers', createProvidersRouter(providerRegistry));

  // Lo que cuelga de un prefijo de API y no coincide con ninguna ruta nunca llega al frontend.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: `Ruta API '${req.originalUrl}' no encontrada.` });
  });
  app.use('/api', apiErrorHandler);

  await mountFrontend(app);

  // Datos de esta PC (carpetas del usuario): se consultan ahora y no en la primera tarea; la primera tarea espera la misma promesa.
  void getUserEnvironment();
  // Precalienta los dos modelos (carga en GPU + `keep_alive`) sin bloquear el arranque; un fallo solo se registra.
  void warmUpModels(getConfig);

  app.listen(PORT, HOST, () => {
    console.log(`JARVIS Core authoritative full-stack host running on http://${HOST}:${PORT}`);
  });

  // Telegram (opcional): segunda vía de entrada de tareas desde un único chat privado. Habla con esta misma API por loopback.
  // Se enciende y apaga en caliente con `telegramEnabled`; el aviso de tareas interrumpidas solo se manda en el arranque del proceso, no al reencender.
  const telegram = telegramConfigFromEnv(process.env, PORT);
  let announceInterrupted = true;
  const syncTelegram = (): void => {
    const wanted = getConfig().telegramEnabled;
    if (!telegram.config) return;
    if (wanted && !stopTelegram) {
      stopTelegram = startTelegram({
        cfg: telegram.config,
        getVoice: () => voiceFor('telegram'),
        interruptedOnStartup: announceInterrupted ? tasks.interruptedOnStartup() : [],
      });
      announceInterrupted = false;
      console.log('[Telegram] Activado.');
    } else if (!wanted && stopTelegram) {
      stopTelegram();
      stopTelegram = undefined;
      console.log('[Telegram] Desactivado desde la configuración.');
    }
  };
  if (telegram.config) {
    for (const warning of telegram.warnings) console.warn(`[Telegram] ${warning}`);
    syncTelegram();
    ConfigManager.onChange(({ prev, next }) => {
      if (prev.telegramEnabled !== next.telegramEnabled) syncTelegram();
    });
  } else {
    console.log(`[Telegram] Desactivado: ${telegram.reason}.`);
  }

  // Arranque de los proveedores en paralelo desde ya: tardan unos 2-3 s en estar listos y, si esperan a la primera petición, la paga la
  // primera carga de la interfaz o la primera tarea. Un fallo no detiene nada: queda como servidor no disponible (se reintenta con un refresco).
  const warmUpStart = Date.now();
  void providerRegistry.discoverAll().then((tools) => {
    const summary = Object.entries(tools).map(([name, list]) => `${name}: ${list.length}`).join(', ');
    console.log(`[Host] Proveedores listos en ${((Date.now() - warmUpStart) / 1000).toFixed(1)} s (${summary}).`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
