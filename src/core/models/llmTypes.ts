/** Formas internas de una consulta al modelo generativo: opciones, resultado crudo y validación. */

import type { TimeSpan } from "../types/audit.ts";

type JsonSchema = Record<string, unknown>;

export interface LlmDispatchResult {
  content: string;
  /** finish_reason === "length": la salida se cortó por el tope de tokens. */
  truncated: boolean;
  rawInput: string;
  rawOutput: string;
  /** Inicio y duración de la petición HTTP (incluye el reintento de transporte). */
  timing: TimeSpan;
}

export const rawOf = ({ rawInput, rawOutput, timing }: LlmDispatchResult) => ({ rawInput, rawOutput, timing });

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export const ok = <T>(value: T): Validation<T> => ({ ok: true, value });

export const fail = (error: string): Validation<never> => ({ ok: false, error });

/** Margen mínimo de tokens de salida: con menos, la consulta no se envía (`reserveCompletionTokens`). */
export const MIN_COMPLETION_TOKENS = 256;

export interface DispatchOptions {
  stage: string;
  system: string;
  user: string;
  /** Pide JSON (json_schema si hay `schema`; si no, json_object). */
  json: boolean;
  schema?: JsonSchema;
  maxTokens: number;
  thinking: boolean;
  temperature: number;
  signal?: AbortSignal;
}

export interface ValidatedDispatch<T> extends Omit<DispatchOptions, "temperature"> {
  /** Temperatura del primer intento (por defecto `BASE_TEMPERATURE`); el reintento usa `RETRY_TEMPERATURE` o más si esta ya la supera. */
  temperature?: number;
  /** Thinking en el reintento; por defecto el mismo. */
  retryThinking?: boolean;
  validate: (res: LlmDispatchResult, isLastAttempt: boolean) => Validation<T>;
}
