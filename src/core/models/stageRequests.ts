/**
 * JARVIS Core — Petición de cada etapa generativa (lista de pendientes, argumentos, pregunta y respuesta final), sin transporte.
 *
 * Reúne en un solo lugar lo que define qué se le pide al modelo en cada etapa: prompts, schema, tope de tokens y thinking.
 * `QwenEngine` la usa para despachar y validar; el laboratorio de evaluación (`eval/`) la usa para armar exactamente la misma
 * petición, de modo que un cambio aquí se refleja en las dos sin copiar nada.
 */

import { BUDGET } from "../budget.ts";
import type { JarvisConfig } from "../config/schema.ts";
import type { ArgsFromViewInput, FinalFromViewInput, PendingFromViewInput, QuestionInput, ReplaceFromViewInput, FindingInput, ChatInput, MemoryFactInput, ReplanInput } from "../contracts.ts";
import { PROMPTS } from "./prompts/generative.ts";

type JsonSchema = Record<string, unknown>;

/** `PROMPTS` es `as const`: sus textos tienen tipo literal. `PromptSet` es la misma forma con textos `string`, para poder pasar otros prompts. */
type Widen<T> = T extends string ? string : T extends (...args: never[]) => unknown ? T : { -readonly [K in keyof T]: Widen<T[K]> };
export type PromptSet = Widen<typeof PROMPTS>;

/** Temperatura del primer intento de toda etapa. */
export const BASE_TEMPERATURE = 0.1;

/** Política de reintento por salida inválida o truncada: temperatura, factor de tokens y mensaje del error de truncado. */
export const RETRY_TEMPERATURE = 0.3;

/**
 * Temperatura de una consulta que se repite porque la anterior no sirvió (argumentos de la misma herramienta en el mismo paso, o la lista de pendientes tras un
 * ítem reescrito idéntico): 0,1 el primero, 0,3 el segundo y 0,5 desde el tercero. Un modelo chico con temperatura baja repite el mismo comando aunque se le muestre su error (traza del 2026-11-09, cuatro
 * repeticiones idénticas); un poco más de temperatura le da otra salida sin volverlo errático. Es independiente del reintento por salida inválida (`RETRY_TEMPERATURE`).
 */
export const escalatedTemperature = (priorAttempts: number): number => (priorAttempts <= 0 ? BASE_TEMPERATURE : priorAttempts === 1 ? RETRY_TEMPERATURE : 0.5);
export const RETRY_TOKEN_FACTOR = 1.5;
export const TRUNCATED = "la salida se truncó por el límite de tokens";

/** Lo que define una consulta al modelo generativo, antes de enviarla. */
export interface StageRequest {
  stage: string;
  system: string;
  user: string;
  /** Pide JSON (json_schema si hay `schema`; si no, json_object). */
  json: boolean;
  schema?: JsonSchema;
  maxTokens: number;
  thinking: boolean;
  /** Thinking en el reintento; por defecto el mismo. */
  retryThinking?: boolean;
  /** Temperatura del primer intento; por defecto `BASE_TEMPERATURE`. */
  temperature?: number;
}

/** Parte de la configuración que fija tokens y thinking por etapa. */
type StageConfig = Pick<JarvisConfig, "qwenMaxTokens" | "thinking">;

/** Argumentos de la herramienta: `json_object` (los schemas de las herramientas son dinámicos), sin thinking. */
export function argumentsStageRequest(input: ArgsFromViewInput, config: StageConfig, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "arguments",
    system: prompts.ARGUMENTS_VIEW.buildSystemPrompt(input.tool, input.environment.platform),
    user: prompts.ARGUMENTS_VIEW.buildUserPrompt(input),
    json: true,
    maxTokens: config.qwenMaxTokens.arguments,
    thinking: false,
    temperature: escalatedTemperature(input.priorAttempts ?? 0),
  };
}

/** Pregunta al usuario (`ask_user`): texto libre, sin thinking. */
export function questionStageRequest(input: QuestionInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "question",
    system: prompts.QUESTION.SYSTEM,
    user: prompts.QUESTION.buildUserPrompt(input),
    json: false,
    maxTokens: BUDGET.ask.maxTokens,
    thinking: false,
  };
}

/** Lista de pendientes: `{ pending: string[] }` (puede venir vacía). Sin thinking, salvo `input.thinking` (razonamiento breve y más tope de tokens). */
export function pendingStageRequest(input: PendingFromViewInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "pending",
    system: prompts.PENDING_VIEW.SYSTEM,
    user: prompts.PENDING_VIEW.buildUserPrompt(input),
    temperature: escalatedTemperature(input.priorRewrites ?? 0),
    json: true,
    schema: {
      type: "object",
      properties: { pending: { type: "array", items: { type: "string" } }, tell: { type: "array", items: { type: "string" } } },
      required: ["pending", "tell"],
      additionalProperties: false,
    },
    maxTokens: input.thinking === true ? BUDGET.pending.thinkingMaxTokens : BUDGET.pending.maxTokens,
    thinking: input.thinking === true,
  };
}

/** Reescritura de un ítem fallido: `{"replace":[...]}`, sin thinking; la temperatura sube si el modelo repite el ítem fallido. */
export function replaceStageRequest(input: ReplaceFromViewInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "replace",
    system: prompts.REPLACE_VIEW.SYSTEM,
    user: prompts.REPLACE_VIEW.buildUserPrompt(input),
    temperature: escalatedTemperature(input.priorRewrites ?? 0),
    json: true,
    schema: {
      type: "object",
      properties: { replace: { type: "array", items: { type: "string" } }, tell: { type: "array", items: { type: "string" } } },
      required: ["replace", "tell"],
      additionalProperties: false,
    },
    maxTokens: BUDGET.pending.maxTokens,
    thinking: false,
  };
}

/** Propuesta de un hecho para la memoria desde «acordate que…»: par corto, determinista. */
export function memoryFactStageRequest(input: MemoryFactInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "memory_fact",
    system: prompts.MEMORY_FACT_VIEW.SYSTEM,
    user: prompts.MEMORY_FACT_VIEW.buildUserPrompt(input),
    temperature: 0,
    json: true,
    schema: {
      type: "object",
      properties: { key: { type: ["string", "null"] }, value: { type: ["string", "null"] } },
      required: ["key", "value"],
      additionalProperties: false,
    },
    maxTokens: 200,
    thinking: false,
  };
}

/** Charla con una tarea en curso: texto corto, sin JSON. */
export function chatStageRequest(input: ChatInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "chat",
    system: input.task === null ? prompts.CHAT_VIEW.SYSTEM_IDLE : prompts.CHAT_VIEW.SYSTEM,
    user: prompts.CHAT_VIEW.buildUserPrompt(input),
    temperature: 0,
    json: false,
    maxTokens: 120,
    thinking: false,
  };
}

/** Replanteo por una nota del usuario: lista corta, determinista. */
export function replanStageRequest(input: ReplanInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "replan",
    system: prompts.REPLAN_VIEW.SYSTEM,
    user: prompts.REPLAN_VIEW.buildUserPrompt(input),
    temperature: 0,
    json: true,
    schema: {
      type: "object",
      properties: { remaining: { type: "array", items: { type: "string" } } },
      required: ["remaining"],
      additionalProperties: false,
    },
    maxTokens: BUDGET.pending.maxTokens,
    thinking: false,
  };
}

/** Hallazgo de un ítem `gather`: salida corta, sin thinking, determinista. */
export function findingStageRequest(input: FindingInput, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "finding",
    system: prompts.FINDING_VIEW.SYSTEM,
    user: prompts.FINDING_VIEW.buildUserPrompt(input),
    temperature: 0,
    json: true,
    schema: {
      type: "object",
      properties: { finding: { type: ["string", "null"] } },
      required: ["finding"],
      additionalProperties: false,
    },
    maxTokens: BUDGET.finding.maxTokens,
    thinking: false,
  };
}

/** LLM 3: respuesta final. Thinking según la configuración; el reintento lo apaga (un final vacío suele ser thinking agotado). */
export function finalStageRequest(input: FinalFromViewInput, config: StageConfig, prompts: PromptSet = PROMPTS): StageRequest {
  return {
    stage: "final_response",
    system: prompts.FINAL_VIEW.SYSTEM,
    user: prompts.FINAL_VIEW.buildUserPrompt(input),
    json: false,
    maxTokens: config.qwenMaxTokens.final,
    thinking: config.thinking,
    retryThinking: false,
  };
}
