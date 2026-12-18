/**
 * JARVIS Core — Cierre de la tarea con Decisión 5 (`checkCompletion`).
 *
 * Cuando el último ítem de la lista termina bien (la lista queda vacía), antes de confirmar con el LLM generativo que no falta nada
 * (~900 ms) se le hace una sola pregunta al modelo de decisión (~50 ms): con la solicitud y todo lo hecho a la vista, ¿la solicitud está cumplida?
 * Si el punto `completion` (`decisionPoints.ts`) acepta la probabilidad de `request_complete`, la tarea cierra `completed` sin llamar al LLM. En cualquier otro caso (no, duda, respuesta
 * inválida o desborde, nada hecho todavía) se cae a la confirmación del LLM como antes: un falso "no" solo cuesta esa llamada, mientras que un falso "sí" cierra la tarea
 * incompleta en silencio, por eso el umbral es más estricto que `THRESHOLDS.verify.cumple`.
 *
 * Antes, la evidencia del plan (`planClosure.ts`, sin modelo): un hallazgo que no llegó al entregable reabre la lista con el ítem que lo agrega; con la lista cubriendo
 * la solicitud (`list_coverage`) y toda la evidencia comprobada, la tarea cierra sin Decisión 5. Decisión 5 queda como red para lo que el plan no sabe juzgar.
 *
 * Solo con `ctx.canFinish() === "completed"` (hay una llamada aprobada y nada quedó abandonado por el usuario): es la misma regla con la que
 * `generatePending` acepta una lista vacía. Si el modelo de decisión no está disponible, rige la pausa de `queryModel` y, agotada,
 * la tarea cierra `unrecoverable`.
 */

import { accepts } from "../../decisionPoints.ts";
import { completionInput } from "../shared/decisionInputs.ts";
import type { EngineEnv } from "../shared/env.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";
import { REAL_DISK } from "../call/postcondition.ts";
import { type DeliverableSuspect, planCheck, planEvidence } from "./planClosure.ts";

type CompletionOutcome =
  /** `by`: `list_coverage` si cerró sin consultar a Decisión 5 (lista cubierta y cumplida); sin él, cerró Decisión 5. */
  | { readonly kind: "complete"; readonly by?: "list_coverage" }
  /** `gaps`: los ítems que cierran los huecos con nombre del plan (`engine/task/planClosure.ts`); sin ellos, rige la confirmación de siempre. */
  | { readonly kind: "incomplete"; readonly gaps?: readonly string[]; readonly rechecks?: readonly string[] }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

/** Lo que se lee de un entregable para la consulta `deliverable_use` (el modelo de decisión tiene contexto chico). */
const DELIVERABLE_VIEW_CHARS = 3000;

/**
 * Las sospechas del cierre por plan que siguen siendo huecos: las que el modelo de decisión no acepta como usadas (`deliverable_use`). Sin la consulta, o si falla, todas
 * (la regla de texto sola, como antes): es un atajo, no un paso que pueda cerrar la tarea.
 */
async function unusedFindings(env: EngineEnv, suspects: readonly DeliverableSuspect[]): Promise<readonly DeliverableSuspect[]> {
  const check = env.decision.checkDeliverables;
  if (suspects.length === 0 || check === undefined) return suspects;
  const items = suspects.map((s) => ({ goal: s.goal, finding: s.finding, file: s.text.slice(0, DELIVERABLE_VIEW_CHARS) }));
  const query = await queryModel(() => check.call(env.decision, { request: env.ctx.task.request, items }, env.runtime.signal), pauseOf(env, "decision"));
  if (!query.ok) return suspects;
  return suspects.filter((_, i) => !accepts("deliverable_use", query.value.uses[i] ?? 0));
}

/**
 * ¿La solicitud está cumplida con lo hecho? `incomplete` ante la duda; si Decision falla tras la pausa, cierra `unrecoverable`. `canReopen`: si la lista todavía
 * puede reabrirse con los huecos del plan (`MAX_REOPENS`); sin eso, los huecos no se buscan y decide Decisión 5.
 */
export async function confirmCompletion(env: EngineEnv, canReopen = false): Promise<CompletionOutcome> {
  const { ctx, runtime } = env;
  env.state.lastCompletion = null;
  if (ctx.canFinish() !== "completed") return { kind: "incomplete" };
  const check = planCheck(ctx, env.deps.disk ?? REAL_DISK, env.llm.extractFinding !== undefined);
  const evidence = planEvidence(ctx, check, await unusedFindings(env, check.suspects));
  if (canReopen && evidence.gaps.length > 0) {
    console.warn(`[Engine] cierre por plan: faltan ${evidence.gaps.length} hallazgo(s) en el entregable.`);
    return { kind: "incomplete", gaps: evidence.gaps, rechecks: evidence.rechecks };
  }
  // Lista cubierta y toda la evidencia comprobada: cierra sin Decisión 5.
  const listCoverage = env.state.listCoverage;
  const listCovered = env.deps.closeByListCoverage?.() !== false && listCoverage !== null && accepts("list_coverage", listCoverage) && ctx.escalations() === 0;
  if (listCovered && evidence.covered) return { kind: "complete", by: "list_coverage" };

  const query = await queryModel(() => env.decision.checkCompletion(completionInput(ctx), runtime.signal), pauseOf(env, "decision"));
  if (!query.ok) {
    // Una respuesta inválida o un desborde de esta consulta no es un modelo caído: es un atajo que no se pudo tomar, y la tarea sigue con la confirmación del LLM.
    if (query.failure === "invalid" || query.failure === "overflow") {
      console.warn(`[Engine] cierre por Decisión 5 no disponible (${query.failure}); se confirma con el LLM.`);
      return { kind: "incomplete" };
    }
    const closure = closeOnFailure(env, null, query.failure, query.error);
    return closure.kind === "cancelled" ? { kind: "cancelled" } : { kind: "close", stopReason: closure.stopReason };
  }
  if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
  env.state.lastCompletion = query.value.requestComplete;
  return { kind: accepts("completion", query.value.requestComplete) ? "complete" : "incomplete" };
}
