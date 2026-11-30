/**
 * JARVIS Core — Tipos del pre-chequeo: la entrada (la llamada candidata con lo que la tarea sabe), el hallazgo y el informe del analizador de comandos.
 */

import type { UserEnvironment } from "../../../environment.ts";

export interface PrecheckFinding {
  /** Etiqueta de revisión que se registra: la misma que habría dado Decisión 3. */
  readonly review: "args_invalid" | "info_missing";
  /** Razón en inglés (va al LLM de argumentos). */
  readonly reason: string;
}

export interface PrecheckSources {
  /** Todo lo que la tarea sabe, en minúsculas y con `/` como separador. */
  readonly text: string;
  /** false si hay resultados guardados aparte: lo que no aparece en `text` puede estar ahí. */
  readonly complete: boolean;
  /** Las URLs que la tarea conoce, tal como están escritas (con mayúsculas), para decirle al modelo cuáles puede usar cuando inventa una. */
  readonly urls?: readonly string[];
}

export interface PrecheckInput {
  readonly tool: string;
  /** `read` o `write` (la política de la herramienta). */
  readonly kind: "read" | "write";
  readonly args: Readonly<Record<string, unknown>>;
  readonly sources: PrecheckSources;
  readonly environment: UserEnvironment;
}

export interface CommandReport {
  readonly syntaxErrors: readonly string[];
  readonly commands: readonly { readonly name: string; readonly kind: string; readonly dashOptions: readonly string[] }[];
  readonly detectedPaths?: readonly string[];
  readonly unresolvablePaths?: readonly string[];
}

/** Analiza un comando de PowerShell. Devuelve null si no se pudo analizar (no se rechaza por eso). */
export type CommandAnalyzer = (command: string) => Promise<CommandReport | null>;
