/** Tipos, tiempos y prefijos de botones que comparten el puente de Telegram y sus comandos. */

import type { Bot } from "grammy";
import { FIXED_TIMEOUTS } from "../core/timeouts.ts";
import type { TaskSummary } from "../core/tasks/types.ts";
import type { VoiceConfig } from "../voice/tts.ts";
import type { TelegramConfig } from "./config.ts";
import type { StatusMessage } from "./statusMessage.ts";

export interface TelegramDeps {
  cfg: TelegramConfig;
  /** Configuración de voz si Telegram debe sumar una nota de voz a la respuesta; `null` si está apagada. Se lee en cada respuesta. */
  getVoice: () => VoiceConfig | null;
  /** Tareas que quedaron abiertas al apagarse el servidor y se cerraron con `restart` al arrancar. */
  interruptedOnStartup?: readonly TaskSummary[];
  /** El bot de grammY; por defecto uno nuevo con `cfg.token`. Las pruebas pasan uno con una API simulada. */
  bot?: Bot;
  /** `false` no abre la conexión con Telegram (ni publica el menú de comandos): las pruebas entregan las actualizaciones a mano. Por defecto `true`. */
  polling?: boolean;
}

export interface TaskState {
  /** El mensaje de progreso y su refresco. */
  status: StatusMessage;
  resultSent: boolean;
  /** Esperas ya mostradas (la API puede repetir el evento de una misma espera). */
  shown: Set<string>;
  /** Último aviso con botones: se le quitan los botones cuando deja de aplicar. */
  prompt?: { key: string; messageId: number };
  /** Pausa activa por modelo no disponible y temporizador breve para distinguir reanudación de cierre inmediato. */
  pausedModel?: string;
  resumeTimer?: ReturnType<typeof setTimeout>;
  finished?: Finish;
}

export type Finish = { state: string; stopReason: string | null };

export const modelLabel = (model: string): string =>
  model === "llm" ? "modelo generativo (LLM)" : model === "decision" ? "modelo de decisión" : model;

export const STATUS_INTERVAL_MS = FIXED_TIMEOUTS.telegramStatusMs; // cada cuánto se actualiza, como mucho, el mensaje de progreso

export const TYPING_INTERVAL_MS = FIXED_TIMEOUTS.telegramTypingMs; // el aviso "escribiendo…" dura 5 s en Telegram

export const RESULT_WAIT_MS = FIXED_TIMEOUTS.telegramResultWaitMs; // espera máxima del resultado tras el fin de la tarea

export const RESUME_DEBOUNCE_MS = 120; // tras salir de una pausa se espera un instante: si la tarea cierra enseguida, no se avisa «retomando»

export const VOICE_MAX_CHARS = 1500; // la nota de voz lee solo el comienzo de una respuesta larga

/** Prefijo de los botones de `/deshacer`. */
export const UNDO_CALLBACK = "ud";

/** Prefijos de los botones de la sesión: la duda del enrutador (`cl:t|n:<id>`) y la oferta de seguir tras un reinicio (`rs:r|s|n:<id>`). */
export const CLARIFY_CALLBACK = "cl";

export const RESUME_CALLBACK = "rs";

/** Ofertas de guardar (doc 06): `po:s|d:<id>` (guardar / descartar) y `mf:<n>` (borrar el hecho n de la lista de `/memoria`). */
export const PENDING_CALLBACK = "po";

export const FORGET_CALLBACK = "mf";

export const FINISH_TITLE: Record<string, string> = {
  completed: "✅ Tarea completada",
  partial: "⚠️ Tarea parcial",
  failed: "❌ Tarea fallida",
  cancelled: "🛑 Tarea cancelada",
};
