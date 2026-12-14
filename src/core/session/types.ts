/**
 * JARVIS Core — Tipos de la sesión (doc de rediseño 05 §2).
 *
 * Una conversación por usuario, persistente y común a todos los canales: Telegram, la interfaz y la voz son vistas de la misma sesión. La sesión no guarda el estado de las
 * tareas: las referencia por id y cada una sigue con su propio log.
 */

import type { TaskMode } from "../ctx/index.ts";
import type { PendingOffer } from "./offers.ts";

export type { PendingOffer } from "./offers.ts";

export const CHANNELS = ["ui", "telegram", "voice", "trigger", "api"] as const;
export type Channel = (typeof CHANNELS)[number];

/**
 * A dónde fue un mensaje.
 * - `new_task`: lanzó una tarea (también una charla sin tarea en curso: D0 la cierra con la respuesta).
 * - `answer`: respondió la pregunta abierta de la tarea.
 * - `correction`: nota al buzón de la tarea (o la instrucción de un rechazo, o el cambio de la lista que espera revisión).
 * - `status`: «¿cómo va?», contestado por código.
 * - `chat`: charla sin tocar la tarea.
 * - `queued`: pedido nuevo en la cola de la sesión.
 * - `clarify`: el enrutador dudó y le preguntó al usuario con botones.
 * - `memory`: «acordate que…»: la sesión propone el hecho y espera la confirmación (doc 06 §3).
 */
export const MESSAGE_DESTINATIONS = ["new_task", "answer", "correction", "status", "chat", "queued", "clarify", "memory"] as const;
export type MessageDestination = (typeof MESSAGE_DESTINATIONS)[number];

export interface Turn {
  readonly id: string;
  readonly at: number;
  readonly channel: Channel;
  readonly from: "user" | "root";
  readonly text: string;
  readonly routedTo?: MessageDestination;
  readonly taskId?: string;
}

export const ENTITY_KINDS = ["file", "folder", "url", "finding", "process", "answer"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

/** Algo que una tarea produjo o tocó, registrado por código al cerrarse (doc 05 §5). */
export interface Entity {
  readonly taskId: string;
  readonly kind: EntityKind;
  readonly value: string;
  readonly at: number;
}

export interface QueuedRequest {
  readonly id: string;
  readonly at: number;
  readonly text: string;
  readonly channel: Channel;
  readonly mode: TaskMode;
}

/** Una duda del enrutador que espera la elección del usuario: ¿el mensaje era para la tarea en curso o es algo nuevo? */
export interface Clarify {
  readonly id: string;
  readonly taskId: string;
  readonly text: string;
  readonly channel: Channel;
  readonly mode: TaskMode;
}

/** Tras un reinicio (doc 05 §8): la tarea que quedó a medias y la oferta de seguirla. */
export interface ResumeOffer {
  readonly id: string;
  readonly taskId: string;
  readonly request: string;
  readonly mode: TaskMode;
  readonly done: readonly string[];
  readonly remaining: readonly string[];
  /** El ítem que estaba corriendo: no se sabe si se hizo. */
  readonly uncertain: string | null;
}

/** La última tarea cerrada: el hilo de la próxima (pedido y respuesta completa). */
export interface LastTask {
  readonly id: string;
  readonly request: string;
  readonly answer: string;
}

export interface SessionData {
  readonly id: string;
  readonly turns: readonly Turn[];
  readonly tasks: readonly string[];
  readonly active: string | null;
  readonly queue: readonly QueuedRequest[];
  readonly entities: readonly Entity[];
  readonly clarify: Clarify | null;
  readonly offer: ResumeOffer | null;
  readonly last: LastTask | null;
  /** Ofertas de guardar un hecho o una rutina que esperan la elección del usuario (las más nuevas al final). */
  readonly pending: readonly PendingOffer[];
}

export type SessionOp =
  | { readonly op: "turn"; readonly turn: Turn }
  | { readonly op: "task"; readonly taskId: string }
  | { readonly op: "active"; readonly taskId: string | null }
  | { readonly op: "enqueue"; readonly request: QueuedRequest }
  | { readonly op: "dequeue"; readonly id: string }
  | { readonly op: "entities"; readonly entities: readonly Entity[] }
  | { readonly op: "clarify"; readonly clarify: Clarify | null }
  | { readonly op: "offer"; readonly offer: ResumeOffer | null }
  | { readonly op: "last"; readonly last: LastTask | null }
  | { readonly op: "pending"; readonly offer: PendingOffer }
  | { readonly op: "pending_done"; readonly id: string }
  | { readonly op: "snapshot"; readonly data: SessionData };

/** Lo que vuelve `POST /message`. */
export interface MessageReply {
  readonly route: MessageDestination;
  readonly taskId?: string;
  /** Lo que ROOT contesta en el acto (estado, charla, confirmación de cola), si contesta algo. */
  readonly reply?: string;
  /** Con `clarify`: la duda que espera la elección (`POST /message/clarify`). */
  readonly clarify?: { readonly id: string; readonly question: string };
  /** Con `memory`: el hecho propuesto, que se confirma con `POST /session/pending`. */
  readonly pending?: PendingOffer;
}

/** Evento de la sesión para los clientes (SSE). */
export type SessionEvent =
  | { readonly type: "session_turn"; readonly turn: Turn }
  | { readonly type: "session_task"; readonly taskId: string; readonly channel: Channel }
  | { readonly type: "session_offer"; readonly offer: ResumeOffer | null }
  /** Una oferta de guardar nueva (`offer`) o una ya resuelta (`done`, su id). */
  | { readonly type: "session_pending"; readonly offer: PendingOffer | null; readonly done?: string };
