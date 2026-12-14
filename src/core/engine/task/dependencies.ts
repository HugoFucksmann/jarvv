/**
 * JARVIS Core — Dependencias entre los ítems de la lista de pendientes.
 *
 * Cuando un ítem no se puede hacer (la reescritura vuelve vacía: `gave_up` en `plan.ts`), cae él; los de atrás que necesitan su resultado caen con él
 * (`blocked_by_failed`, con `deps` apuntando al abandonado) y los independientes siguen. La dependencia la juzga Decisión con una pregunta `noul` por ítem
 * («¿B necesita el resultado de A?»), así un ítem imposible (por ejemplo, un archivo en una carpeta protegida) no se lleva puesto el resto del pedido.
 *
 * Solo suma continuidad: si el modelo de decisión no lo implementa, falla o responde mal, no hay veredicto y caen todos los de atrás (ante la duda, no se ejecutan
 * sin lo que podrían necesitar).
 */

import { accepts } from "../../decisionPoints.ts";
import { clip } from "../../utils.ts";
import type { EngineEnv } from "../shared/env.ts";

/** Ítems de atrás que se preguntan por consulta; los demás se toman como dependientes (ante la duda, quedan detrás del fallido). */
const MAX_DEPENDENCY_ITEMS = 8;

/**
 * Para cada ítem de `later`, si necesita el resultado de `failed`; `null` si no hay veredicto (decision no lo implementa o falló). Es una exigencia opcional: un fallo
 * del modelo no pausa la tarea.
 */
export async function dependentsOf(env: EngineEnv, failed: string, later: readonly string[]): Promise<boolean[] | null> {
  const { ctx, runtime } = env;
  const check = env.decision.checkDependencies;
  if (check === undefined || later.length === 0) return null;
  const asked = later.slice(0, MAX_DEPENDENCY_ITEMS);
  try {
    const { dependent } = await check({ request: clip(ctx.task.request.replace(/\s+/g, " ").trim(), 600), blocked: failed, items: asked }, runtime.signal);
    if (dependent.length !== asked.length) return null;
    return [...dependent.map((p) => accepts("dependency", p)), ...later.slice(asked.length).map(() => true)];
  } catch (error) {
    if (!runtime.cancelled) console.warn(`[Engine] dependencias entre ítems no disponibles (${error instanceof Error ? error.message : String(error)}); caen todos los de atrás.`);
    return null;
  }
}
