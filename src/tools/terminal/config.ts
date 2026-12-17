/** Nombres y topes del proveedor `jarvis_terminal`. */

import { argCapsOf } from "../../core/tools/manifest.ts";
import { FIXED_TIMEOUTS, TIMEOUT_DEFAULTS } from "../../core/timeouts.ts";
import type { ProviderTool } from "../../core/types/provider.ts";

export const TERMINAL_SERVER = "jarvis_terminal";
export const RUN_COMMAND = "run_command";

/** Espera por omisión y tope de `timeoutSec` (los valores de `timeouts.ts`; la configuración los cambia con `waitSec`). */
export const DEFAULT_WAIT_SEC = TIMEOUT_DEFAULTS.runCommandDefaultWaitSec;
export const MAX_WAIT_SEC = TIMEOUT_DEFAULTS.runCommandMaxWaitSec;
/** Procesos vivos a la vez. */
export const MAX_LIVE_PROCESSES = 8;
/**
 * Largo máximo de `command`: el mismo tope con el que el manifiesto lo registra en el contexto (`argCaps`). Un comando más largo lo ejecutaría entero pero
 * el usuario (al confirmar), la revisión y el verificador solo verían el principio.
 */
export const MAX_COMMAND_CHARS = argCapsOf(TERMINAL_SERVER, RUN_COMMAND).command ?? 1000;
export const MAX_INPUT_CHARS = 1000;
/** Cuánto se espera a que cierren los flujos de un proceso que ya terminó (un hijo puede heredarlos). */
export const CLOSE_GRACE_MS = 300;
/** Veces que se intenta escribir el archivo de ayudas antes de seguir sin ellas el resto de la sesión. */
export const MAX_HELPERS_ATTEMPTS = 3;
/** Plazo para que el sistema arranque PowerShell. */
export const SPAWN_TIMEOUT_MS = FIXED_TIMEOUTS.spawnMs;
/** Lápidas de procesos terminados que se recuerdan a la vez (ver `ended`). */
export const MAX_ENDED = 64;
/** Un proceso terminado cuya salida nadie leyó, o su lápida, se olvida pasado este tiempo. */
export const RETAIN_FINISHED_MS = FIXED_TIMEOUTS.retainFinishedMs;
export const SAFETY_MARGIN_MS = FIXED_TIMEOUTS.safetyMarginMs;
/** Reserva de la cabecera y las notas dentro del tope del resumen. */
export const HEADER_RESERVE = 320;
/** Una secuencia de escape que quedó partida al final de un fragmento se retiene hasta este largo. */
export const MAX_ESCAPE_CARRY = 64;

/** El mensaje de PowerShell cuando algo quiso preguntar en modo no interactivo (inglés y español). */
export const NON_INTERACTIVE = /NonInteractive mode|modo no interactivo/i;

// Solo el esquema (tipos, enums y límites): el criterio de cada herramienta y la ayuda de sus parámetros que lee el modelo están en `core/tools/catalog/`.
const RUN_COMMAND_TOOL: ProviderTool = {
  name: RUN_COMMAND,
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string" },
      pid: { type: "integer" },
      input: { type: "string" },
      timeoutSec: { type: "integer" },
      cwd: { type: "string" },
    },
    additionalProperties: false,
  },
};

export const TOOLS: readonly ProviderTool[] = [RUN_COMMAND_TOOL];
