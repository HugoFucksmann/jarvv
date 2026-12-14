/**
 * JARVIS Core — Cierre de la tarea y respuesta final.
 *
 * `finalize` escribe el estado terminal una sola vez (`finish`) y, en un `apply` posterior, el `result`. El estado sale de
 * la tabla de `terminalStateFor`: sin motivo, `completed`; con motivo, el que le corresponde según los efectos y las
 * llamadas aprobadas.
 *
 * Respuesta final (`result`):
 * - `cancelled`: siempre `forFallback` (texto fijo, sin modelo).
 * - LLM caído (un fallo anterior ya lo marcó): directo a `forFallback`, sin consultarlo.
 * - En los demás cierres, LLM 3 con `forFinal`. Si `forFinal` no entra (efectos que exceden la reserva), o LLM 3 falla por
 *   cualquier causa (caído, salida inválida, cancelación), `forFallback` con `origin = fallback`.
 *
 * El `finish` va antes de la respuesta: la vista final lee el estado y el motivo ya escritos.
 */

import type { ResultEntry, StopReason } from "../../ctx/index.ts";
import { terminalStateFor } from "../../ctx/index.ts";
import { ContextOverflowError, renderFallback, renderFinal, renderStatusNote } from "../../render/index.ts";
import { finalRenderOptions, finalViewOptions, windowOptions } from "../shared/decisionInputs.ts";
import { stripNoChangesFiller } from "./finalClean.ts";
import type { EngineEnv } from "../shared/env.ts";
import { pauseOf, queryModel } from "../shared/failures.ts";

/** Por qué cerró la tarea cuando el motivo de detención no alcanza (`no_alternatives` agrupa varias causas; un `completed` puede cerrar sin Decisión 5): la traza debe poder leerlo. */
export type ClosingCause =
  | "identical_rewrite" // la reescritura volvió a proponer el ítem que falló, también tras el reintento con más temperatura
  | "items_dropped" // el plan se vació con algún ítem abandonado (no se pudo hacer, o dependía de uno que no se pudo)
  | "nothing_left" // lista vacía y sin llamada aprobada con la que cerrar
  | "failure_streak" // más de `maxEscalations` pasos fallidos seguidos
  | "list_covered"; // cierre `completed` sin Decisión 5: la lista cubría el pedido, todos sus ítems se cumplieron y ningún paso falló

/** Cómo cierra la tarea: `null` = `completed`; si no, el motivo de detención (y, si el flujo la distingue, la causa). */
export interface Closing {
  readonly stopReason: StopReason | null;
  readonly cause?: ClosingCause;
}

export async function finalize(env: EngineEnv, closing: Closing): Promise<void> {
  const { ctx } = env;
  if (ctx.isClosed()) return;
  if (closing.cause !== undefined) {
    try {
      env.sink.closing?.({ cause: closing.cause });
    } catch {
      // La traza es accesoria: un fallo suyo no cambia el cierre.
    }
  }

  // Un paso que seguía en curso al cerrar (cancelación, servicio caído, denegación) no queda `running` en una tarea terminal.
  for (const step of ctx.find("steps", { state: "running" })) ctx.apply({ op: "update", target: step.id, value: { state: "failed" } });

  const state = closing.stopReason === null ? "completed" : terminalStateFor(closing.stopReason, ctx.find("calls", {}));
  ctx.apply({ op: "finish", target: "task", value: { state, stopReason: closing.stopReason } });

  ctx.apply({ op: "set", target: "result", value: await answer(env) });
}

async function answer(env: EngineEnv): Promise<ResultEntry> {
  const { ctx, runtime } = env;
  const fallback = (): ResultEntry => ({ text: renderFallback(ctx.view.forFallback(windowOptions())).text, origin: "fallback" });

  if (ctx.task.state === "cancelled" || env.state.llmDown) return fallback();

  let view: string;
  try {
    view = renderFinal(ctx.view.forFinal(finalViewOptions()), finalRenderOptions()).text;
  } catch (error) {
    if (!(error instanceof ContextOverflowError)) throw error;
    console.error(`[Engine] ${error.message}; respuesta de respaldo.`);
    return fallback();
  }

  // Charla (D0): una tarea completa sin ítems ni pasos. La respuesta final está hecha para resumir resultados («la tarea se completó sin cambios»).
  if (env.llm.generateChat !== undefined && ctx.task.state === "completed" && ctx.find("plan", {}).length === 0 && ctx.find("steps", {}).length === 0) {
    const generateChat = env.llm.generateChat.bind(env.llm);
    const chat = await queryModel(() => generateChat({ message: ctx.task.request, task: null }, runtime.signal), pauseOf(env, "llm"));
    if (chat.ok) return { text: chat.value.response, origin: "model" };
    console.error(`[Engine] la charla falló (${chat.failure}); se usa la respuesta final.`);
  }

  // Qwen ya repite una vez una salida inválida: aquí no se repite.
  const query = await queryModel(() => env.llm.generateFinalFromView({ view }, runtime.signal), pauseOf(env, "llm"));
  if (!query.ok) {
    console.error(`[Engine] LLM 3 falló (${query.failure}); respuesta de respaldo.`);
    return fallback();
  }
  // Con la tarea incompleta, el encabezado fijo va antes de lo que redactó el modelo.
  const failed = [...new Set(ctx.find("steps", { state: "failed" }).map((x) => x.instruction))];
  const fallbackView = ctx.view.forFallback(windowOptions());
  const note = renderStatusNote(fallbackView, failed);
  // sin cambios en la computadora, se quita la frase de relleno «no se realizaron cambios…» (salvo que el pedido pregunte por cambios).
  const response = stripNoChangesFiller(query.value.response, ctx.task.request, fallbackView.effects.length > 0);
  return { text: note === null ? response : `${note}\n\n${response}`, origin: "model" };
}