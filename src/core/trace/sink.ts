/**
 * JARVIS Core — Receptor de la captura para la traza: los tipos de los eventos y el receptor vacío.
 *
 * Vive aparte de `capture.ts` (los envoltorios) para que `contracts.ts` pueda declarar `EngineDeps.sink` sin importar un archivo que a su
 * vez importa de `contracts.ts`.
 */

import type { ProviderCallResult } from "../types/provider.ts";
import type { StageId } from "../types/stages.ts";

/** Consulta a un modelo que se captura; `stage` es uno de `STAGES`. */
export interface LlmCapture {
  readonly stage: StageId;
  /** Versión del contexto (`ctx.n`) cuando empezó la consulta. */
  readonly n: number;
  readonly startedAt: number;
  readonly durationMs: number;
  /** Parte de `durationMs` que la consulta esperó turno en el carril de inferencia (`models/lane.ts`); el resto es del modelo. */
  readonly laneWaitMs?: number;
  /** Entrada cruda enviada al modelo, si se conoce. */
  readonly input: string | null;
  /** Salida cruda del modelo, si se conoce (también en una salida inválida). */
  readonly output: string | null;
  /** Mensaje del error si la consulta falló. */
  readonly error: string | null;
}

export interface ToolCapture {
  readonly provider: string;
  readonly tool: string;
  /** Argumentos resueltos tal como se despacharon. */
  readonly args: Record<string, unknown>;
  readonly startedAt: number;
  readonly durationMs: number;
  /** Resultado crudo; `null` si la herramienta lanzó. */
  readonly result: ProviderCallResult | null;
  readonly error: string | null;
}

/** Por qué cerró la tarea, más fino que `stopReason` (que agrupa causas distintas bajo `no_alternatives`). Solo para la traza: el motor no decide con ello. */
export interface ClosingCapture {
  readonly cause: string;
}

export interface CaptureSink {
  llm(event: LlmCapture): void;
  tool(event: ToolCapture): void;
  closing?(event: ClosingCapture): void;
}

/** Receptor vacío: la versión por defecto cuando no hay traza. */
export const NULL_SINK: CaptureSink = Object.freeze({
  llm: () => undefined,
  tool: () => undefined,
});
