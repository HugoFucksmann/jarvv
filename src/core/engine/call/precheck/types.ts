/**
 * JARVIS Core — Tipos del pre-chequeo: la entrada (la llamada candidata con lo que la tarea sabe), el hallazgo y el informe del analizador de comandos.
 */

import type { Confidentiality, Integrity } from "../../../ctx/index.ts";
import type { UserEnvironment } from "../../../environment.ts";

/** Un trozo de lo que la tarea sabe, con quién lo escribió (taint, doc de rediseño 08 §3). `text` ya está normalizado como `PrecheckSources.text`. */
export interface Segment {
  readonly text: string;
  readonly integrity: Integrity;
  readonly confidentiality: Confidentiality;
  /** De dónde salió: `request`, `answer`, `memory`, `thread` o el id de la llamada. */
  readonly origin: string;
}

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
  /**
   * Lo mismo, en trozos etiquetados (taint). No incluye las instrucciones de los pasos ni los argumentos de las llamadas: los escribió el modelo, y un valor que copió
   * de una página no se vuelve confiable por eso (el «blanqueo» que el pre-chequeo sí admite, porque solo pregunta si el valor aparece en algo).
   */
  readonly segments?: readonly Segment[];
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
