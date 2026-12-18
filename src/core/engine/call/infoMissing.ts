/**
 * JARVIS Core — Qué hacer tras una llamada rechazada por `info_missing`.
 *
 * `info_missing` tiene dos orígenes y solo uno sabe qué falta:
 * - El pre-chequeo (`engine/call/precheck/`): un argumento obligatorio quedó vacío y el resumen de la llamada dice cuál (`missingArgOf`). Hay un dato concreto que pedir: se pregunta enseguida.
 * - La revisión de argumentos: duda y no dice qué. Pregunta a la primera era pedirle al usuario algo que nadie identificó (traza `nu7g`: preguntó «¿cuál es el último modelo de GPT?», un dato que
 *   debía buscar). Se reintenta con el motivo a la vista (`BUDGET.maxInfoMissingRetriesPerStep`); si D3 insiste, lo que se le pregunta es cómo seguir (`askStuck`), no un dato.
 */

import { BUDGET } from "../../budget.ts";
import type { TaskContext } from "../../ctx/index.ts";
import { isUnnamedTarget, missingArgOf } from "../../tools/missingArg.ts";

/** `ask_param`: preguntar por el parámetro que falta. `ask_stuck`: preguntar cómo seguir. `retry`: volver a intentar sin preguntar. */
type InfoMissingAction = "ask_param" | "ask_stuck" | "retry";

export function infoMissingAction(ctx: TaskContext, stepId: string, callId: string): InfoMissingAction {
  const calls = ctx.find("calls", { stepId });
  const call = calls.find((c) => c.id === callId);
  if (missingArgOf(call?.summary ?? null) !== null || isUnnamedTarget(call?.summary ?? null)) return "ask_param";
  const earlier = calls.filter((c) => c.id !== callId && c.status === "info_missing" && missingArgOf(c.summary) === null).length;
  return earlier >= BUDGET.maxInfoMissingRetriesPerStep ? "ask_stuck" : "retry";
}
