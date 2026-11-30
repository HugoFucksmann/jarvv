/**
 * JARVIS Core — Cierre de la tarea con Decisión 5 (`checkCompletion`).
 *
 * Cuando el último ítem de la lista termina bien (la lista queda vacía), antes de confirmar con el LLM generativo que no falta nada
 * (~900 ms) se le hace una sola pregunta al modelo de decisión (~50 ms): con la solicitud y todo lo hecho a la vista, ¿la solicitud está cumplida?
 * Si responde que sí con probabilidad de al menos `THRESHOLDS.completion.approve`, la tarea cierra `completed` sin llamar al LLM. En cualquier otro caso (no, duda, respuesta
 * inválida o desborde, nada hecho todavía) se cae a la confirmación del LLM como antes: un falso "no" solo cuesta esa llamada, mientras que un falso "sí" cierra la tarea
 * incompleta en silencio, por eso el umbral es más estricto que `THRESHOLDS.verify.cumple`.
 *
 * Solo con `ctx.canFinish() === "completed"` (hay una llamada aprobada y nada quedó abandonado por el usuario): es la misma regla con la que
 * `generatePending` acepta una lista vacía. Si el modelo de decisión no está disponible, rige la pausa de `queryModel` y, agotada,
 * la tarea cierra `unrecoverable`.
 */

import { THRESHOLDS } from "../../thresholds.ts";
import { completionInput } from "../shared/decisionInputs.ts";
import type { EngineEnv } from "../shared/env.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";
import { findRequirementGaps } from "./requirements.ts";

type CompletionOutcome =
  /** `by`: `list_coverage` si cerró sin consultar a Decisión 5 (lista cubierta y cumplida); sin él, cerró Decisión 5. */
  | { readonly kind: "complete"; readonly by?: "list_coverage" }
  /** `gaps`: los pasos que cierran lo que el libro de requisitos halló sin cubrir (`engine/task/requirements.ts`); sin ellos, rige la confirmación de siempre. */
  | { readonly kind: "incomplete"; readonly gaps?: readonly string[] }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

/** Los requisitos de la solicitud (la primera lista de pendientes) y si la lista todavía puede reabrirse; con ellos el cierre consulta el libro de requisitos. */
interface RequirementsLedger {
  readonly requirements: readonly string[];
  readonly canReopen: boolean;
}

/**
 * ¿La solicitud está cumplida con lo hecho? `incomplete` ante la duda; si Decision falla tras la pausa (§6.1), cierra `unrecoverable`. Con el libro de requisitos
 * (`ledger`), aun con Decisión 5 segura de que está cumplida, un requisito sin datos o sin volcar al entregable impide cerrar y devuelve el paso que lo cubre.
 */
export async function confirmCompletion(env: EngineEnv, ledger: RequirementsLedger | null = null): Promise<CompletionOutcome> {
  const { ctx, runtime } = env;
  env.state.lastCompletion = null;
  if (ctx.canFinish() !== "completed") return { kind: "incomplete" };
  // Lista cubierta y cumplida: el libro de requisitos sigue mandando (un requisito de información sin datos reabre la lista); sin huecos, cierra sin Decisión 5.
  const listCoverage = env.state.listCoverage;
  if (env.deps.closeByListCoverage?.() !== false && listCoverage !== null && listCoverage >= THRESHOLDS.completion.listCoverageClose && ctx.escalations() === 0) {
    if (ledger !== null && ledger.canReopen) {
      const gaps = await findRequirementGaps(env, ledger.requirements);
      if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
      if (gaps.length > 0) return { kind: "incomplete", gaps };
    }
    return { kind: "complete", by: "list_coverage" };
  }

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
  if (ledger !== null && ledger.canReopen) {
    const gaps = await findRequirementGaps(env, ledger.requirements);
    if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
    if (gaps.length > 0) return { kind: "incomplete", gaps };
  }
  return { kind: query.value.requestComplete >= THRESHOLDS.completion.approve ? "complete" : "incomplete" };
}
