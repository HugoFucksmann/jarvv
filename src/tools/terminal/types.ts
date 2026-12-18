/** Estado de los procesos que sigue el proveedor y opciones con las que se construye. */

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { EventEmitter } from "node:events";
import type { CodePages } from "./codepages.ts";
import type { LineAssembler, OutputBuffer, OutputDecoder } from "./output.ts";

export type WaitResult = "finished" | "waiting_input" | "running" | "cancelled";

export interface StreamState {
  readonly decoder: OutputDecoder;
  readonly lines: LineAssembler;
  /** Secuencia de escape incompleta al final del último fragmento. */
  escapeCarry: string;
  /** Número de orden (`Tracked.seq`) de la última vez que cambió la línea abierta y de la última línea completa. */
  currentSeq: number;
  completedSeq: number;
  chars: number;
}

export interface Tracked {
  readonly pid: number;
  readonly taskId: string;
  readonly child: ChildProcessWithoutNullStreams;
  readonly command: string;
  readonly cwd: string;
  readonly startedAt: number;
  readonly spawnMs: number;
  readonly buffer: OutputBuffer;
  readonly events: EventEmitter;
  readonly streams: readonly [StreamState, StreamState];
  /** Contador de fragmentos recibidos: ordena la actividad de los dos flujos sin depender del reloj. */
  seq: number;
  /** `seq` en el momento de la última respuesta (`input`): lo anterior ya se respondió y no puede volver a tomarse por un prompt. */
  answeredSeq: number;
  lastOutputAt: number;
  totalChars: number;
  /** La tarea que lo lanzó se completó y lo dejó corriendo: ninguna otra tarea lo puede continuar, su salida no se guarda y es lo primero que se cierra si hace falta lugar. */
  orphan: boolean;
  exitCode: number | null;
  /** El proceso terminó y sus flujos se cerraron (o venció el plazo de gracia). */
  done: boolean;
  /** Terminó, pero otro proceso que lanzó heredó su salida y la mantiene abierta: lo que escriba ya no se recoge. */
  detached: boolean;
  endedAt: number | null;
  /** Se lanzó cargando las ayudas de PowerShell. */
  readonly usesHelpers: boolean;
  /** Las ayudas no se pudieron cargar y el proceso salió sin correr el comando (`HELPERS_UNAVAILABLE_EXIT`). */
  helpersUnavailable: boolean;
  /** Archivo donde el proceso deja las categorías de sus errores de PowerShell (`ERRORS_ENV`). */
  readonly errorsFile: string;
  /** Las categorías leídas al terminar (vacío: ninguna o no se pudieron leer). */
  errorCategories: readonly string[];
}

/** Lo que se recuerda de un proceso terminado cuya salida ya se entregó. */
export interface Ended {
  readonly taskId: string;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly endedAt: number;
}

export interface PromptCandidate {
  readonly text: string;
  readonly terminated: boolean;
}

export interface TerminalOptions {
  /** Directorio de trabajo de un comando nuevo sin `cwd`. Por defecto, la carpeta personal del usuario. */
  readonly defaultCwd?: string;
  /** Solo para pruebas: otra plataforma. */
  readonly platform?: NodeJS.Platform;
  /** Procesos vivos a la vez (por defecto `MAX_LIVE_PROCESSES`). */
  readonly maxLive?: number;
  /** Variables de entorno que NO hereda el comando (sin distinguir mayúsculas): `server.ts` pasa las que cargó de `.env`. */
  readonly envRemove?: readonly string[];
  /** Ayudas de PowerShell (`Read-Host` respondible y envoltorios; `powershell.ts`). Por defecto, sí; con `false`, PowerShell como antes de tenerlas. */
  readonly helpers?: boolean;
  /** Carpeta del archivo de ayudas (por defecto, `jarvis-terminal` en la carpeta temporal del usuario). */
  readonly helpersDir?: string;
  /** Dentro de las ayudas, los envoltorios de las herramientas del sistema que escriben en la página OEM/ANSI. Por defecto, sí. */
  readonly legacyTools?: boolean;
  /** Páginas de códigos para decodificar lo que no llega en UTF-8. Por defecto, las del sistema. */
  readonly codePages?: CodePages;
  /** Silencios de la detección de prompts (`prompts.ts`), en milisegundos. */
  readonly promptIdleMs?: number;
  readonly weakPromptIdleMs?: number;
  readonly terminatedPromptIdleMs?: number;
  /** Directorios permitidos leídos en vivo: valida `cwd` de un comando nuevo (vacío = sin restricción). */
  readonly allowedDirectories?: () => readonly string[];
  /** Espera por omisión y tope de `timeoutSec`, leídos en cada llamada (`runCommandDefaultWaitSec`, `runCommandMaxWaitSec`). Por defecto, 30 y 300 s. */
  readonly waitSec?: () => { readonly default: number; readonly max: number };
}
