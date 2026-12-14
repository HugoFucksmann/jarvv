/**
 * JARVIS Core — Verificación del resultado de una llamada.
 *
 * Una sola vía: el modelo de decisión (Decisión 4, `verifyResult`), con las preguntas `noul` de `VERIFY_CHECKS` (`ok`,
 * `cumple`) mapeadas a `reason`: falla `ok` → `no_usable_data`; falla solo `cumple` → `not_accomplished`; si fallan ambas
 * gana la primera de la tabla (`no_usable_data`). Aprueba solo si pasan todas (`verdictOf`). El criterio es el del paso.
 *
 * - `tool_error` y `exception` se rechazan SIN consultar al modelo, con `no_usable_data`.
 * - La lectura de un ítem `gather` se verifica extrayendo su hallazgo (`finding.ts`): aprobada con el hecho `finding_<itemId>`, o rechazada con `no_finding`.
 * - `interrupted` y `denied` no se verifican: su `verdict` queda `null`.
 * - Respuesta inválida de Decision: se repite una vez; si persiste, `service_unavailable`. Desborde: `unrecoverable` sin
 *   `error`. Cancelación: la llamada queda ejecutada y sin veredicto.
 * - El veredicto y la razón se escriben juntos en un único `apply` (regla 4).
 */

import { effectsOf } from "../../tools/manifest.ts";
import type { CallVerdict, VerdictReason } from "../../ctx/index.ts";
import { VERIFIABLE_CALL_STATUSES } from "../../ctx/index.ts";
import { verifyInput } from "../shared/decisionInputs.ts";
import { ARGS_REVIEWS, VERIFY_CHECKS } from "../../contracts.ts";
import type { ArgsReview, ReviewDecision, VerifyCheckKey } from "../../contracts.ts";
import { accepts, DECISION_POINTS, type DecisionPointId, zoneOf } from "../../decisionPoints.ts";
import type { EngineEnv } from "../shared/env.ts";
import { knownVerifyAnswers, postconditionOf } from "./postcondition.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";
import { checkFinding, setFindingOp } from "./finding.ts";

type VerifyOutcome =
  | { readonly kind: "verified"; readonly verdict: CallVerdict; readonly reason: VerdictReason | null }
  | { readonly kind: "skipped" }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

/** Punto de decisión de cada pregunta de `VERIFY_CHECKS` (`decisionPoints.ts`). */
const VERIFY_POINT: Readonly<Record<VerifyCheckKey, DecisionPointId>> = { ok: "verify_ok", cumple: "verify_cumple" };

/** Corte efectivo de aceptación de un punto: si su zona de duda acepta, el borde de abajo de la zona; si no, el de arriba. */
const acceptCut = (point: DecisionPointId): number => {
  const { zones, inBand } = DECISION_POINTS[point];
  return inBand.kind === "side" && inBand.value === "accept" ? zones.reject : zones.accept;
};

/** Corte efectivo de aceptación de cada pregunta de `VERIFY_CHECKS` (lo lee el laboratorio de eval); la decisión la toma `verdictOf` con la tabla. */
export const VERIFY_APPROVE: Readonly<Record<VerifyCheckKey, number>> = {
  ok: acceptCut("verify_ok"),
  cumple: acceptCut("verify_cumple"),
};

/**
 * Resultado de la revisión de argumentos: `approved` si el punto `review` (o `review_sensitive` con `strict`) acepta su probabilidad; si no, la opción de
 * rechazo más probable. Sin la probabilidad de `approved` en la respuesta se conserva la opción que eligió el modelo.
 * `strict`: comandos del nivel 2 de la lista negra en modo automático y escrituras amarillas. `reversible`: el diario la deshace por completo y no tiene taint; en la zona de duda
 * del punto (entre `reject` y `accept`) se aprueba (doc de rediseño 04 §4: un falso «sí» solo es caro si no se puede deshacer). Bajo la zona se rechaza igual.
 */
export function reviewOutcome(decision: Pick<ReviewDecision, "review" | "probabilities">, strict = false, reversible = false): ArgsReview {
  const approved = decision.probabilities.approved;
  if (typeof approved !== "number") return decision.review;
  const point = strict ? "review_sensitive" : "review";
  if (accepts(point, approved)) return "approved";
  if (reversible && zoneOf(point, approved) === "band") return "approved";
  const rejections = ARGS_REVIEWS.filter((r) => r !== "approved");
  return rejections.reduce((best, r) => ((decision.probabilities[r] ?? 0) > (decision.probabilities[best] ?? 0) ? r : best), rejections[0]);
}

/**
 * Veredicto de las respuestas de Decision: aprueba solo si pasan todas las preguntas de `VERIFY_CHECKS`; si no, la razón es
 * la de la primera que no pasa, en el orden de la tabla.
 *
 * `action`: una escritura ya ejecutada cuya poscondición el código no puede comprobar (`run_command`, `open_on_screen`, `pc_settings`…). Ahí `cumple` en su zona de
 * duda aprueba con aviso (`unconfirmed`, doc de rediseño 04 §4): rechazarla lleva a repetir algo que quizás sí funcionó. Bajo la zona se rechaza igual.
 */
export function verdictOf(
  answers: Readonly<Record<VerifyCheckKey, number>>,
  action = false,
): { verdict: CallVerdict; reason: VerdictReason | null; unconfirmed?: true } {
  const failed = VERIFY_CHECKS.find(({ key }) => !accepts(VERIFY_POINT[key], answers[key]));
  if (failed === undefined) return { verdict: "approved", reason: null };
  if (action && failed.key === "cumple" && zoneOf(VERIFY_POINT.cumple, answers.cumple) === "band") return { verdict: "approved", reason: null, unconfirmed: true };
  return { verdict: "rejected", reason: failed.reason };
}

/** El hecho que lleva el aviso de una acción aprobada sin confirmar a la respuesta final (`STATE`). */
const unconfirmedOp = (callId: string, instruction: string, stepId: string) =>
  ({ op: "set", target: `facts.unconfirmed_${callId}`, value: { value: `Could not confirm this was done: ${instruction}`, stepId } }) as const;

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

  // Lo que el código puede comprobar no se le pregunta al modelo. Una escritura del catálogo se verifica en el disco: cumplida, se aprueba; no cumplida, se rechaza.
  // Sin poscondición comprobable, es una acción: `cumple` en duda aprueba con aviso (`verdictOf`).
  // Un agente externo (`verify.doneWhen`, doc de rediseño 03 §5): su cabecera dice si terminó, con lo que cambió en la carpeta de trabajo. Terminado, se aprueba sin D4.
  // Mientras sigue trabajando se rechaza por código, y la escalera lo continúa con la misma herramienta (R1, `{ handle }`).
  const doneWhen = effectsOf(call.tool)?.verify?.doneWhen;
  if (doneWhen !== undefined && call.status === "ok") {
    if (doneWhen.test(call.summary ?? "")) return record("approved", null);
    if (/^\s*status:\s*running\b/i.test(call.summary ?? "")) return record("rejected", "not_accomplished");
  }

  let action = false;
  if (call.status === "ok" && call.kind === "write") {
    const post = postconditionOf(call.tool, call.args, env.deps.disk);
    if (post === "unmet") return record("rejected", "not_accomplished");
    if (post === "met") return record("approved", null);
    action = true;
  }

  // La lectura de un ítem `gather` se verifica extrayendo su hallazgo (`engine/call/finding.ts`): con respuesta anclada en los datos, aprobada y guardada; sin ella, `no_finding`.
  const finding = await checkFinding(env, call);
  if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
  if (finding.kind === "none") return record("rejected", "no_finding");
  if (finding.kind === "found") {
    ctx.apply([{ op: "update", target: callId, value: { verdict: "approved", reason: null } }, setFindingOp(finding.itemId, finding.finding, call.stepId)]);
    return { kind: "verified", verdict: "approved", reason: null };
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

  const { verdict, reason, unconfirmed } = verdictOf(query.value.answers, action);
  if (unconfirmed === true) {
    ctx.apply([{ op: "update", target: callId, value: { verdict, reason } }, unconfirmedOp(callId, ctx.find("steps", {}).find((s) => s.id === call.stepId)?.instruction ?? call.tool, call.stepId)]);
    return { kind: "verified", verdict, reason };
  }
  return record(verdict, reason);
}