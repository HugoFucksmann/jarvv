/**
 * JARVIS Core — Tipo de los ítems del plan (doc de rediseño 01 §3.2): `gather` (obtener información) o `act` (cambiar algo en la PC).
 *
 * Una consulta al modelo de decisión por cada tanda de ítems nuevos (primera lista, reescritura, reapertura, edición del usuario). Es opcional: si el modelo no la
 * implementa, falla o responde mal, los ítems quedan con `kind` null y la tarea sigue igual. Por ahora solo se registra; lo usan los hallazgos y el cierre por plan (F3b).
 */

import { accepts } from "../../decisionPoints.ts";
import type { PlanItem } from "../../ctx/index.ts";
import { clip } from "../../utils.ts";
import type { EngineEnv } from "../shared/env.ts";

/** Ítems por consulta; los demás quedan sin tipo. */
const MAX_KIND_ITEMS = 12;

export async function classifyItems(env: EngineEnv, ids: readonly string[]): Promise<void> {
  const { ctx, runtime } = env;
  const classify = env.decision.classifyItems;
  if (classify === undefined || ids.length === 0) return;
  const items = ids.slice(0, MAX_KIND_ITEMS).map((id) => ctx.get(id) as PlanItem | undefined).filter((item): item is PlanItem => item !== undefined && item.state === "pending");
  if (items.length === 0) return;
  try {
    const { gather } = await classify({ request: clip(ctx.task.request.replace(/\s+/g, " ").trim(), 600), items: items.map((item) => item.goal) }, runtime.signal);
    if (gather.length !== items.length || runtime.cancelled || ctx.isClosed()) return;
    ctx.apply(items.map((item, i) => ({ op: "update" as const, target: item.id, value: { kind: accepts("item_kind", gather[i]) ? ("gather" as const) : ("act" as const) } })));
  } catch (error) {
    if (!runtime.cancelled) console.warn(`[Engine] tipo de los ítems no disponible (${error instanceof Error ? error.message : String(error)}); quedan sin tipo.`);
  }
}
