/**
 * JARVIS Core — Argumentos generados y contratos de entrada y salida del modelo generativo.
 */

import type { TimeSpan } from "./audit.ts";

export interface ArgumentsGenerationResult {
  args: Record<string, unknown>;
  rawInput: string;
  rawOutput: string;
  timing: TimeSpan;
  failedAttempts?: FailedAttempt[];
}

/** Intercambio cuya salida no se pudo usar. */
export interface FailedAttempt {
  rawInput: string;
  rawOutput: string;
  error: string;
  timing?: TimeSpan;
}
