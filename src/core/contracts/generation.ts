/** Modelo generativo: entradas y resultados de cada etapa y la interfaz `EngineLLM`. */

import type { UserEnvironment } from "../environment.ts";
import type { ArgumentsGenerationResult } from "../types/arguments.ts";
import type { ProviderTool } from "../types/provider.ts";
import type { TimeSpan } from "../types/audit.ts";
import type { cleanInputSchema } from "../utils.ts";
import type { PreviousTask } from "./decisions.ts";

export interface ArgsFromViewInput {
  readonly tool: ProviderTool;
  readonly cleanedSchema: ReturnType<typeof cleanInputSchema>;
  readonly environment: UserEnvironment;
  /** Texto de `renderArgs(ctx.view.forArgs(...))`. */
  readonly view: string;
  /** Intentos previos de esta herramienta en este paso que no se aprobaron; sube la temperatura (`escalatedTemperature`). Por defecto 0. */
  readonly priorAttempts?: number;
}

export interface QuestionInput {
  /** Texto de `renderAsk(ctx.view.forAsk())`. */
  readonly view: string;
}

export interface QuestionGenerationResult {
  readonly question: string;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface FinalFromViewInput {
  /** Texto de `renderFinal(ctx.view.forFinal(...))`. */
  readonly view: string;
  /** La tarea anterior, si el pedido la continúa. */
  readonly thread?: PreviousTask;
}

export interface FinalGenerationResult {
  readonly response: string;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface PendingFromViewInput {
  /** Texto de `renderPending(ctx.view.forPending(...))`. */
  readonly view: string;
  /** La tarea anterior, si el pedido la continúa. */
  readonly thread?: PreviousTask;
  /** Veces que la lista salió idéntica a la del ítem fallido en esta recuperación; sube la temperatura (`escalatedTemperature`). Por defecto 0. */
  readonly priorRewrites?: number;
  /** Razonamiento breve (`reasoning_effort: low`): la lista que el usuario revisa en el modo deliberativo. Por defecto, sin thinking. */
  readonly thinking?: boolean;
}

/**
 * Reescritura de un ítem fallido (doc de rediseño 01 §4.2). El modelo ve solo el ítem fallido y lo que lo rodea; devuelve con qué reemplazarlo. Los ítems de atrás no
 * los toca: no están en su respuesta.
 */
export interface ReplaceFromViewInput {
  /** Texto de `renderPending(ctx.view.forPending([]))`: REQUEST, STATE, USER, DONE y FAIL. */
  readonly view: string;
  /** El ítem que falló. */
  readonly failed: string;
  /** Por qué falló, en una línea fija por causa. */
  readonly why: string;
  /** Los ítems que siguen (solo para contexto: no se cambian). */
  readonly later: readonly string[];
  readonly thread?: PreviousTask;
  /** Veces seguidas que la reescritura repitió el ítem fallido; sube la temperatura. */
  readonly priorRewrites?: number;
}

/** Ítems que reemplazan al fallido, ya validados: uno = el mismo objetivo de otra forma; varios = el objetivo partido; vacío = no se puede hacer. */
export interface ReplaceGenerationResult {
  readonly replace: readonly string[];
  /** Lo que solo hay que decirle, ofrecerle o preguntarle al usuario (que algo no existe, opciones): no es un ítem; lo dice la respuesta final. Vacío o ausente: nada. */
  readonly tell?: readonly string[];
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

/** Extracción de un hallazgo (doc de rediseño 01 §5): la respuesta a un ítem `gather` sacada de los datos de su lectura. */
export interface FindingInput {
  /** El ítem del plan (lo que había que averiguar). */
  readonly item: string;
  /** Los datos de la lectura aprobada (resumen o resultado completo, recortado). */
  readonly data: string;
}

export interface FindingResult {
  /** La respuesta corta, copiando valores de los datos; `null` si los datos no la traen. */
  readonly finding: string | null;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

/** Replanteo de lo pendiente por una nota del usuario (buzón, doc de rediseño 05 §4). Lo hecho no se toca. */
export interface ReplanInput {
  readonly request: string;
  readonly done: readonly string[];
  readonly remaining: readonly string[];
  readonly note: string;
}

/** Charla: el mensaje y el pedido de la tarea en curso, o `null` si no hay ninguna (la respuesta a un pedido que D0 clasificó como charla). */
export interface ChatInput {
  readonly message: string;
  readonly task: string | null;
}

export interface ChatReply {
  readonly response: string;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface MemoryFactInput {
  readonly message: string;
}

/** Un par propuesto para la memoria; `null` si el mensaje no dice un hecho. Lo confirma el usuario. */
export interface MemoryFactProposal {
  readonly fact: { readonly key: string; readonly value: string } | null;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface ReplanResult {
  /** Los ítems que quedan, ya con la nota aplicada (vacía: la nota pide no hacer nada más). */
  readonly remaining: readonly string[];
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

/** Lista de pendientes ya validada (textos no vacíos): el primero es la instrucción del paso; vacía = nada por hacer. */
export interface PendingGenerationResult {
  readonly pending: readonly string[];
  /** Lo que solo hay que decirle, ofrecerle o preguntarle al usuario: no es un ítem; lo dice la respuesta final. Vacío o ausente: nada. */
  readonly tell?: readonly string[];
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface EngineLLM {
  generateArgumentsFromView(input: ArgsFromViewInput, signal?: AbortSignal): Promise<ArgumentsGenerationResult>;
  generateQuestion(input: QuestionInput, signal?: AbortSignal): Promise<QuestionGenerationResult>;
  /** Lista de pendientes, al inicio de cada vuelta. */
  generatePendingFromView(input: PendingFromViewInput, signal?: AbortSignal): Promise<PendingGenerationResult>;
  /** Reescritura del ítem fallido (`{"replace":[...]}`). */
  generateReplaceFromView(input: ReplaceFromViewInput, signal?: AbortSignal): Promise<ReplaceGenerationResult>;
  /** LLM 3: respuesta final. */
  generateFinalFromView(input: FinalFromViewInput, signal?: AbortSignal): Promise<FinalGenerationResult>;
  /** Hallazgo de un ítem `gather` (`{"finding": "..." | null}`). Opcional: sin él, la lectura se verifica con Decisión 4 como antes. */
  extractFinding?(input: FindingInput, signal?: AbortSignal): Promise<FindingResult>;
  /** Replanteo de lo pendiente con una nota del usuario (`{"remaining":[...]}`). Opcional: sin él, la nota solo queda a la vista de los argumentos. */
  generateReplan?(input: ReplanInput, signal?: AbortSignal): Promise<ReplanResult>;
  /** Memoria (doc 06 §3): propone un par desde «acordate que…». */
  proposeMemoryFact?(input: MemoryFactInput, signal?: AbortSignal): Promise<MemoryFactProposal>;
  /** Charla (opcional: sin ella, la respuesta final). La usan la sesión, con una tarea en curso, y el cierre de una tarea que D0 clasificó como charla. */
  generateChat?(input: ChatInput, signal?: AbortSignal): Promise<ChatReply>;
}

// ───────────────────────── Dependencias del motor ─────────────────────────
