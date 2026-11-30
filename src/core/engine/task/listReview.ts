/**
 * JARVIS Core — Revisión de la lista de pendientes por el usuario (modo deliberativo).
 *
 * Antes del primer paso, la tarea se pausa y le muestra al usuario la lista que armó el modelo (`requestListReview`). El usuario puede:
 * - aprobarla tal cual;
 * - editarla él mismo (ítems cambiados, quitados o reordenados): su lista pasa a ser la de la tarea sin consultar al modelo;
 * - pedirle al modelo un cambio con una instrucción: `generatePending` rehace la lista con ese pedido a la vista y se vuelve a mostrar;
 * - rechazarla sin instrucción o cancelar: la tarea se cancela.
 *
 * Aprobada, la tarea sigue con el flujo de siempre (`runTaskLoop`). Esta función solo decide la lista; no registra nada en el contexto.
 */

import { BUDGET } from "../../budget.ts";
import { clipWithin } from "../shared/args.ts";
import type { EngineEnv } from "../shared/env.ts";
import { generatePending } from "./pending.ts";
import { exactlyDistinct } from "./pendingList.ts";

type ListReview =
  | { readonly kind: "approved"; readonly list: readonly string[] }
  | { readonly kind: "cancelled" }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" };

const CANCELLED: ListReview = { kind: "cancelled" };

/**
 * La lista que dejó el usuario, lista para ejecutar: cada ítem sin espacios sobrantes y recortado a `BUDGET.caps.step`, sin ítems vacíos ni repetidos y con a lo sumo
 * `BUDGET.maxSteps` ítems (la tarea no pasa de ese tope de pasos). Vacía si no quedó ningún ítem.
 */
export function editedList(items: readonly string[]): string[] {
  return exactlyDistinct(items.map((item) => clipWithin(item.trim(), BUDGET.caps.step))).slice(0, BUDGET.maxSteps);
}

/** Muestra `proposed` al usuario y devuelve la lista con la que sigue la tarea. */
export async function reviewList(env: EngineEnv, proposed: readonly string[]): Promise<ListReview> {
  const { ctx, runtime } = env;
  let list = proposed;
  for (;;) {
    const decision = await runtime.requestListReview({ items: list });
    if (runtime.cancelled || ctx.isClosed()) return CANCELLED;
    if (decision.kind === "approved") return { kind: "approved", list: decision.items ?? list };
    if (decision.kind === "cancelled" || decision.instruction === null) return CANCELLED;

    const next = await generatePending(env, list, { feedback: clipWithin(decision.instruction, BUDGET.feedbackMax), thinking: true });
    if (next.kind === "cancelled") return CANCELLED;
    if (next.kind === "close") return next;
    // Si el modelo no devolvió ningún ítem, se conserva la lista y se vuelve a mostrar.
    if (next.kind === "next") list = next.list;
  }
}
