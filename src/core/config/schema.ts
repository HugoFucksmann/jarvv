/**
 * JARVIS Core — Forma de la configuración: qué campos existe y cuáles solo se editan en el archivo.
 * Los valores por defecto están en `defaults.ts`, la validación en `normalize.ts` y la persistencia en `manager.ts`.
 */

import type { BlacklistEntry } from "../policy/blacklist.ts";

export interface StdioServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/** Tope de tokens de salida por etapa del LLM. */
export interface QwenMaxTokens {
  arguments: number;
  final: number;
}

export interface JarvisConfig {
  qwenUrl: string;
  qwenModel: string;
  /**
   * Solo gobierna `final_response`. Las demás etapas lo fijan en código:
   * arguments y verify_stage => false.
   */
  thinking: boolean;
  /** Debe coincidir con el contexto real del motor (num_ctx / OLLAMA_CONTEXT_LENGTH). */
  qwenNumCtx: number;
  qwenMaxTokens: QwenMaxTokens;
  /**
   * Cuánto conserva Ollama cargados los modelos desde la última consulta (`keep_alive` de cada request: duración como `30m` o `2h`, `-1` = sin límite, `0` = descargar
   * al terminar). Sin esto rige el valor del servidor (5 minutos por defecto): la primera tarea tras una pausa paga la carga en frío. Se manda a los dos modelos.
   */
  modelKeepAlive: string;
  qwenTimeoutMs: number;
  qwenThinkingTimeoutMs: number;
  decisionUrl: string;
  /** Tag del modelo de decisión en el servidor (Ollama local o una URL remota); viaja en el campo `model`. */
  decisionModel: string;
  /** Ventana de contexto del modelo de decisión según su contrato. */
  decisionMaxContext: number;
  decisionTimeoutMs: number;
  /** Pausa acumulada máxima (ms) por consulta cuando el LLM o Decision no responden; 0 = sin pausa. */
  modelUnavailablePauseMaxMs: number;
  /** Directorios a los que pueden acceder las herramientas; lista vacía = sin restricción. */
  allowedDirectories: string[];
  freeSearchMcp: StdioServerConfig;
  providerTimeoutMs: number;
  /** Overrides de plazo (ms) por herramienta: clave `servidor:herramienta` o `herramienta`. Ganan sobre el plazo del catálogo y sobre `providerTimeoutMs` (`timeouts.ts`). */
  toolTimeoutsMs: Record<string, number>;
  /** Overrides de plazo (ms) por modelo: clave el tag (`qwen3.5:4b`; `<tag>#thinking` para el razonamiento). Ganan sobre `qwenTimeoutMs`, `qwenThinkingTimeoutMs` y `decisionTimeoutMs`. */
  modelTimeoutsMs: Record<string, number>;
  /** `run_command`: segundos que espera una llamada por omisión y tope de su `timeoutSec`. El plazo de la herramienta sigue al tope (tope + 15 s). */
  runCommandDefaultWaitSec: number;
  runCommandMaxWaitSec: number;
  /** `web_search`: tope (ms) de cada consulta al modelo juez. */
  webJudgeTimeoutMs: number;
  /** SSE: intervalo (ms) del `ping` que mantiene abierta la conexión. */
  sseKeepAliveMs: number;
  /** Al apagar el servidor: espera máxima (ms) a que terminen las tareas. */
  shutdownDrainMs: number;
  /** Registro de trazas: una carpeta por tarea terminada más una línea en `index.jsonl` (lo consume el laboratorio; Jarvis nunca lo lee). */
  traceEnabled: boolean;
  /** Carpeta donde se guardan las trazas (una subcarpeta por tarea terminada). Una ruta relativa se resuelve contra el directorio de trabajo. Se cambia solo en `jarvis-config.json`. */
  traceDir: string;
  /** Días que se conservan los resultados crudos (`refsDir`) y las trazas; lo más viejo se borra al arrancar y cada 6 horas. 0 = no se borra nada. Las refs de una tarea retenida en memoria no se tocan. */
  retentionDays: number;
  /** Días que se conservan los logs de eventos de tareas terminales (`data/tasks/*.jsonl`); 0 = no se borran por antigüedad. */
  logRetentionDays: number;
  /** Tope de tamaño total en disco (en MB) compartido entre `refsDir`, las trazas y los logs; si se supera, se borran los más antiguos primero. 0 = sin tope por tamaño. */
  retentionMaxMb: number;
  /** Carpeta de los resultados crudos de las refs; una ruta relativa se resuelve contra el directorio de trabajo del proceso. */
  refsDir: string;
  /** Lista negra de herramientas que modifican el sistema (rechazo `tool_rejected`; ver `policy/blacklist.ts`). */
  blacklist: BlacklistEntry[];
  /**
   * Único switch de aprobación. Los niveles de riesgo (`policy/tiers.ts`) están siempre activos: verde sin confirmación ni revisión; amarillo lo confirma el usuario,
   * o con `autoMode` lo valida la revisión de argumentos (Decisión 3) con umbral estricto; rojo (borrar, sobrescribir, comandos que modifican) siempre lo confirma el
   * usuario. Lo prohibido (Guard, lista negra `blocked`) sigue rechazado. Se lee en cada llamada: se puede cambiar con la tarea en curso.
   */
  autoMode: boolean;
  /** Con la lista de pendientes cubierta (cobertura >= `THRESHOLDS.completion.listCoverageClose`), todos sus ítems cumplidos y ningún paso fallido, la tarea cierra sin consultar a Decisión 5 (`engine/task/completion.ts`). Encendido por defecto; `false` vuelve a consultarla siempre. */
  closeByListCoverage: boolean;
  /**
   * `web_search`: puntuar los fragmentos con el modelo de decisión (2B). Apagado, el estado y los fragmentos salen solo del orden léxico (BM25). Se lee en cada llamada.
   * Empieza encendido: en la evaluación, sin el modelo la tool responde algo en 4 de 5 preguntas sin respuesta; con él, en 1 de 5.
   */
  webSearchUseJudge: boolean;
  /**
   * Delegación a Claude Code (ruta `agents`, `tools/agents/claudeCodeProvider.ts`). Apagada por defecto: necesita el comando `claude` instalado y con sesión. Cada lanzamiento
   * lo confirma el usuario viendo el sobre (carpeta, permiso, red, minutos), también con `autoMode`.
   */
  claudeCodeEnabled: boolean;
  /** Permiso por defecto del agente: `read` (leer y buscar), `edit` (además editar archivos) o `full` (además ejecutar comandos). */
  claudeCodePermission: "read" | "edit" | "full";
  /** El agente puede usar la red (WebFetch, WebSearch). */
  claudeCodeNetwork: boolean;
  /** Tope de minutos de un encargo: vencido, se corta el proceso. */
  claudeCodeMaxMinutes: number;
  /** Carpeta de trabajo si el pedido no nombra una que exista; vacía: sin carpeta no se delega. */
  claudeCodeWorkdir: string;
  /** Modelo (`--model`); vacío: el del comando. */
  claudeCodeModel: string;
  /** Voz (TTS local, servidor compatible con OpenAI: `scripts/phonon_server.py`). La interfaz lee en voz alta cada respuesta final. Se lee en cada respuesta. */
  voiceEnabled: boolean;
  /** Además de texto, Telegram responde con una nota de voz (necesita `ffmpeg` en el PATH). */
  telegramVoice: boolean;
  /** Bot de Telegram encendido. Se aplica en caliente (el server lo arranca o lo detiene); sin `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID` en el entorno no hay bot, esté como esté. */
  telegramEnabled: boolean;
  /** URL base del servidor TTS (solo http o https). */
  voiceUrl: string;
  /** Voz del servidor TTS (`GET /v1/audio/voices` las lista); "default" usa la predeterminada. */
  voiceName: string;
}

/** Origen de la configuración vigente: quien construye un motor se lo pasa (la raíz de composición decide de dónde sale). Se llama en cada uso, así un cambio en caliente se respeta. */
export type ConfigSource = () => JarvisConfig;

/**
 * Campos de un servidor MCP que definen QUÉ proceso lanza Jarvis. Solo se cambian editando `jarvis-config.json` y reiniciando:
 * la API HTTP (`POST /config`) los ignora, para que un cliente local no pueda fijar el ejecutable que se lanzará al arrancar.
 */
export const LAUNCH_ONLY_KEYS = ["command", "args", "env", "cwd"] as const;

/**
 * Claves de primer nivel que dicen DÓNDE escribe o borra Jarvis (`refsDir`, `traceDir`: la retención y las trazas actúan sobre esas carpetas).
 * Se ignoran por HTTP.
 * Igual que `LAUNCH_ONLY_KEYS`, solo se cambian editando `jarvis-config.json`.
 */
export const FILE_ONLY_KEYS = ["refsDir", "traceDir"] as const;

/** Parche parcial: los servidores MCP y qwenMaxTokens se fusionan campo a campo. */
export type ConfigPatch = Partial<
  Omit<JarvisConfig, "freeSearchMcp" | "qwenMaxTokens">
> & {
  freeSearchMcp?: Partial<StdioServerConfig>;
  qwenMaxTokens?: Partial<QwenMaxTokens>;
};
