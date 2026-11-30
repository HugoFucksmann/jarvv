/**
 * JARVIS Core — Verificación del resultado de una llamada.
 *
 * Una sola vía: el modelo de decisión (Decisión 4, `verifyResult`), con las preguntas `noul` de `VERIFY_CHECKS` (`ok`,
 * `cumple`) mapeadas a `reason`: falla `ok` → `no_usable_data`; falla solo `cumple` → `not_accomplished`; si fallan ambas
 * gana la primera de la tabla (`no_usable_data`). Aprueba solo si pasan todas (`verdictOf`). El criterio es el del paso.
 *
 * - `tool_error` y `exception` se rechazan SIN consultar al modelo, con `no_usable_data`.
 * - `interrupted` y `denied` no se verifican: su `verdict` queda `null`.
 * - Respuesta inválida de Decision: se repite una vez; si persiste, `service_unavailable`. Desborde: `unrecoverable` sin
 *   `error`. Cancelación: la llamada queda ejecutada y sin veredicto.
 * - El veredicto y la razón se escriben juntos en un único `apply` (regla 4).
 */

import type { CallVerdict, VerdictReason } from "../../ctx/index.ts";
import { VERIFIABLE_CALL_STATUSES } from "../../ctx/index.ts";
import { verifyInput } from "../shared/decisionInputs.ts";
import { ARGS_REVIEWS, VERIFY_CHECKS } from "../../contracts.ts";
import type { ArgsReview, ReviewDecision, VerifyCheckKey } from "../../contracts.ts";
import { THRESHOLDS } from "../../thresholds.ts";
import type { EngineEnv } from "../shared/env.ts";
import { knownVerifyAnswers, postconditionOf } from "./postcondition.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";

type VerifyOutcome =
  | { readonly kind: "verified"; readonly verdict: CallVerdict; readonly reason: VerdictReason | null }
  | { readonly kind: "skipped" }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

/** Corte de cada pregunta de `VERIFY_CHECKS`: la pregunta aprueba solo si su probabilidad llega a él (valores y mediciones en `thresholds.ts`). */
export const VERIFY_APPROVE: Readonly<Record<VerifyCheckKey, number>> = THRESHOLDS.verify;

/**
 * Resultado de la revisión de argumentos con umbral: `approved` si su probabilidad llega a `THRESHOLDS.review`; si no, la opción de
 * rechazo más probable. Sin la probabilidad de `approved` en la respuesta se conserva la opción que eligió el modelo.
 * `approveAt` permite un umbral más estricto (`THRESHOLDS.reviewSensitive`, comandos del nivel 2 de la lista negra en modo automático).
 */
export function reviewOutcome(decision: Pick<ReviewDecision, "review" | "probabilities">, approveAt: number = THRESHOLDS.review): ArgsReview {
  const approved = decision.probabilities.approved;
  if (typeof approved !== "number") return decision.review;
  if (approved >= approveAt) return "approved";
  const rejections = ARGS_REVIEWS.filter((r) => r !== "approved");
  return rejections.reduce((best, r) => ((decision.probabilities[r] ?? 0) > (decision.probabilities[best] ?? 0) ? r : best), rejections[0]);
}

/**
 * Veredicto de las respuestas de Decision: aprueba solo si pasan todas las preguntas de `VERIFY_CHECKS`; si no, la razón es
 * la de la primera que no pasa, en el orden de la tabla (5.3).
 */
export function verdictOf(answers: Readonly<Record<VerifyCheckKey, number>>): { verdict: CallVerdict; reason: VerdictReason | null } {
  const failed = VERIFY_CHECKS.find(({ key }) => !(answers[key] >= VERIFY_APPROVE[key]));
  return failed === undefined ? { verdict: "approved", reason: null } : { verdict: "rejected", reason: failed.reason };
}

export async function verifyCall(env: EngineEnv, callId: string): Promise<VerifyOutcome> {
  const { ctx, runtime } = env;
  const call = ctx.find("calls", { id: callId })[0];
  if (call === undefined) throw new Error(`verifyCall: la llamada ${callId} no existe.`);

  if (!(VERIFIABLE_CALL_STATUSES as readonly string[]).includes(call.status)) return { kind: "skipped" };

  const record = (verdict: CallVerdict, reason: VerdictReason | null): VerifyOutcome => {
    ctx.apply({ op: "update", target: callId, value: { verdict, reason } });
    return { kind: "verified", verdict, reason };
  };

  // D3: sin consulta al modelo.
  if (call.status === "tool_error" || call.status === "exception") return record("rejected", "no_usable_data");
  // Una escritura que no halló la ruta o la carpeta no escribió nada: no hay resultado que juzgar.
  if (call.status === "not_found" && call.kind === "write") return record("rejected", "no_usable_data");
  // Sin datos (`no_data`: la herramienta dice que no hubo resultado; en las de lectura, un resultado vacío es un error por política): tampoco hace falta preguntar.
  if (call.status === "no_data") return record("rejected", "no_usable_data");

  // N5: lo que el código puede comprobar no se le pregunta al modelo. Una escritura del catálogo se verifica en el disco: cumplida, se aprueba; no cumplida, se rechaza.
  if (call.status === "ok" && call.kind === "write") {
    const post = postconditionOf(call.tool, call.args, env.deps.disk);
    if (post === "unmet") return record("rejected", "not_accomplished");
    if (post === "met") return record("approved", null);
  }

  const view = verifyInput(ctx.view.forVerify(callId));
  // Lo que el código ya sabe no se le pregunta al modelo (`knownVerifyAnswers`): si lo sabe todo, ni se consulta.
  const known = knownVerifyAnswers(call.tool, call.status, call.summary);
  if (VERIFY_CHECKS.every(({ key }) => known[key] !== undefined)) {
    const { verdict, reason } = verdictOf(known as Record<VerifyCheckKey, number>);
    return record(verdict, reason);
  }
  const query = await queryModel(() => env.decision.verifyResult({ ...view, known }, runtime.signal), pauseOf(env, "decision"));

  if (!query.ok) {
    const closure = closeOnFailure(env, call.stepId, query.failure, query.error);
    return closure.kind === "cancelled" ? { kind: "cancelled" } : { kind: "close", stopReason: closure.stopReason };
  }
  // Una cancelación que llega justo con la respuesta: la llamada queda sin veredicto y el paso no sigue.
  if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };

  const { verdict, reason } = verdictOf(query.value.answers);
  return record(verdict, reason);
}