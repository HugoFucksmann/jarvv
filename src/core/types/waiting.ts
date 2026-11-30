/**
 * JARVIS Core — Qué espera una tarea del usuario: la lista de pendientes que revisar, una operación que aprobar o una pregunta que responder; y la pausa por un modelo caído.
 *
 * Son solo datos: los produce el ejecutor (`engine/shared/runtime.ts`) y los leen quienes muestran la espera (la traza, la API, Telegram). Viven acá para que esos
 * lectores no dependan del motor.
 */

import type { JsonObject } from "../ctx/index.ts";
import type { ListLevel } from "../policy/blacklist.ts";
import type { ApprovalTier } from "../policy/tiers.ts";
import type { Capability } from "../types.ts";

/** Regla de la lista negra asociada a una solicitud de aprobación. */
interface ApprovalBlacklist {
  readonly id: string;
  readonly level: ListLevel;
}

/** Mutación que espera confirmación del usuario. */
export interface ApprovalRequest {
  readonly id: string;
  readonly provider: string;
  readonly tool: string;
  readonly capability: Capability;
  /** Motivo fijo que da el Guard. */
  readonly reason: string;
  /** Argumentos tal como se registrarán (recortados), no los resueltos: pueden contener el contenido de una ref. */
  readonly args: JsonObject;
  /** ¿Se ofrece «aprobar siempre en esta tarea»? Falso para lo obligatorio de Guard, la lista negra y lo que no se pudo resolver: solo admiten «una vez». */
  readonly canRemember?: boolean;
  /** Nivel de riesgo de la escritura (`green` | `yellow` | `red`). */
  readonly tier?: ApprovalTier;
  /** Regla de lista negra que motivó o condicionó la aprobación. */
  readonly blacklist?: ApprovalBlacklist;
}

export type ApprovalOutcome =
  | { readonly kind: "approved"; readonly remember?: boolean }
  | { readonly kind: "rejected"; readonly instruction: string | null }
  | { readonly kind: "cancelled" };

/** Lista de pendientes que espera la revisión del usuario antes del primer paso (modo deliberativo): la inicial y cada una que el modelo rehace a pedido suyo. */
export interface ListReviewRequest {
  readonly id: string;
  /** Los ítems de la lista, en orden: el primero es el primer paso. */
  readonly items: readonly string[];
}

/**
 * `approved` sin `items` aprueba la lista tal cual; con `items` es la lista que dejó el usuario tras editarla (no se consulta al modelo).
 * `rejected` con `instruction` pide al modelo que rehaga la lista con ese cambio; sin ella, el rechazo cancela la tarea.
 */
export type ListReviewOutcome =
  | { readonly kind: "approved"; readonly items?: readonly string[] }
  | { readonly kind: "rejected"; readonly instruction: string | null }
  | { readonly kind: "cancelled" };

/** `model`: la redactó el modelo; `process`: la pide un proceso de `run_command`; `engine`: la armó el código (pregunta de atasco). */
export type QuestionSource = "model" | "process" | "engine";

export interface PendingQuestion {
  readonly id: string;
  readonly stepId: string;
  readonly question: string;
  readonly source: QuestionSource;
  readonly pid?: string;
}

export type QuestionOutcome =
  | { readonly kind: "answered"; readonly answer: string }
  | { readonly kind: "cancelled" };

/** Espera actual de la tarea. */
export type Waiting =
  | { readonly kind: "list"; readonly request: ListReviewRequest }
  | { readonly kind: "approval"; readonly request: ApprovalRequest }
  | { readonly kind: "question"; readonly question: PendingQuestion };

/** Pausa temporal de la tarea mientras un modelo no está disponible (§6.1). */
export interface ModelPause {
  readonly since: number;
  readonly model: string;
}
