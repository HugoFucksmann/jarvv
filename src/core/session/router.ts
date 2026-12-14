/**
 * JARVIS Core — Enrutador de mensajes de la sesión (doc de rediseño 05 §3): a dónde va cada mensaje, del más barato al más caro.
 *
 * | # | Situación                                  | Quién decide                          | Destino |
 * | 1 | Botón o comando                            | el cliente, por sus endpoints         | la espera correspondiente |
 * | 2 | No hay tarea en curso                      | nadie: tarea nueva (D0 adentro decide charla o tarea) | `new_task` |
 * | 3 | La tarea espera la respuesta a una pregunta | punto `is_answer` (`noul`)            | sí: `answer`; no: fila 4; duda: `clarify` |
 * | 4 | La tarea corre o espera otra cosa          | `routeMessage` (`choice` de 4)         | `correction`, `status`, `chat`, `new_request`; margen chico: `clarify` |
 *
 * Equivocarse cuesta caro (un pedido nuevo tomado por respuesta arruina la pregunta), así que la duda no se adivina: se pregunta con botones. Si el modelo de decisión no
 * responde, también. Este módulo solo decide; lo hace `SessionManager`.
 */

import type { IActionDecision, MessageRoute } from "../contracts.ts";
import { zoneOf } from "../decisionPoints.ts";
import { THRESHOLDS } from "../thresholds.ts";
import { errorMessage } from "../utils.ts";

export interface ActiveTaskView {
  readonly request: string;
  /** Los ítems abiertos del plan. */
  readonly items: readonly string[];
  /** La pregunta abierta de la tarea, si espera una respuesta. */
  readonly question: string | null;
}

export type RouteDecision =
  | { readonly kind: "new_task" }
  | { readonly kind: "answer" }
  | { readonly kind: MessageRoute }
  | { readonly kind: "clarify"; readonly why: "is_answer" | "message_route" | "unavailable" };

type SessionDecision = Pick<IActionDecision, "isAnswer" | "routeMessage">;

/**
 * Las preguntas cortas de estado («¿cómo vas?», «¿falta mucho?», «¿terminaste?»), por código: el modelo de decisión lee «¿cómo vas?» como un saludo
 * (medido en `eval/exp/session_router.ts`). Solo el mensaje entero; algo más largo va al modelo.
 */
const STATUS_QUESTION = /^¿?\s*(?:y\s+)?(?:c[oó]mo\s+(?:vas|va|viene|anda|andás|vamos)(?:\s+(?:con\s+(?:eso|la\s+tarea|lo\s+(?:m[ií]o|que\s+te\s+ped[ií])))?)?|en\s+qu[eé]\s+(?:and[aá]s|est[aá]s|vas|paso\s+est[aá]s)|(?:te\s+)?falta\s+mucho|(?:ya\s+)?terminaste|(?:ya\s+)?est[aá]s?\s+listo|todav[ií]a\s+no\s+terminaste)\s*\??$/i;

export const isStatusQuestion = (message: string): boolean => STATUS_QUESTION.test(message.trim().replace(/[!.]+$/, ""));

/** Fila 4: las cuatro opciones; si las dos primeras quedan cerca, duda. */
async function routeRunning(decision: SessionDecision, active: ActiveTaskView, message: string, signal?: AbortSignal): Promise<RouteDecision> {
  if (isStatusQuestion(message)) return { kind: "status" };
  if (decision.routeMessage === undefined) return { kind: "clarify", why: "unavailable" };
  try {
    const { probabilities } = await decision.routeMessage({ request: active.request, items: active.items, message }, signal);
    const ranked = (Object.entries(probabilities) as [MessageRoute, number][]).sort((a, b) => b[1] - a[1]);
    const [first, second] = ranked;
    if (first === undefined) return { kind: "clarify", why: "message_route" };
    if (second !== undefined && first[1] - second[1] < THRESHOLDS.messageRouteMargin) return { kind: "clarify", why: "message_route" };
    return { kind: first[0] };
  } catch (error) {
    console.warn(`[Session] el enrutador no respondió (${errorMessage(error)}); se pregunta al usuario.`);
    return { kind: "clarify", why: "unavailable" };
  }
}

export async function routeMessage(decision: SessionDecision, active: ActiveTaskView | null, message: string, signal?: AbortSignal): Promise<RouteDecision> {
  if (active === null) return { kind: "new_task" };
  if (active.question !== null) {
    // Sin el punto, como hasta ahora: con una pregunta abierta, el mensaje es su respuesta.
    if (decision.isAnswer === undefined) return { kind: "answer" };
    let p: number;
    try {
      p = (await decision.isAnswer({ question: active.question, message }, signal)).answers;
    } catch (error) {
      console.warn(`[Session] is_answer no respondió (${errorMessage(error)}); se pregunta al usuario.`);
      return { kind: "clarify", why: "unavailable" };
    }
    const zone = zoneOf("is_answer", p);
    if (zone === "accept") return { kind: "answer" };
    if (zone === "band") return { kind: "clarify", why: "is_answer" };
  }
  return routeRunning(decision, active, message, signal);
}
