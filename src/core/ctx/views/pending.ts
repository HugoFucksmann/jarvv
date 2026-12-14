/**
 * `forPending`: lo que necesita la consulta que mantiene la lista de pendientes. La solicitud y la
 * lista anterior (parámetro: la guarda el motor), lo hecho con la instrucción del paso que lo cumplió, sus `args` y su resumen, los intentos no
 * aprobados desde lo último que salió bien (con su razón: los fallos de pasos anteriores solo los ve esta vista) y la entrada del usuario (más, si hay, el pedido de cambios sobre la lista que se le mostró).
 */

import { attemptsSinceProgress, doneCalls, lastN, recentWindowSize } from "../derive.ts";
import type { ContextData } from "../types.ts";
import { callViewOf, envViewsOf, failureViewOf, findingViewsOf, userInputViewsOf } from "./shared.ts";
import type { PendingView, PendingViewOptions } from "./types.ts";

export function buildPendingView(data: ContextData, previous: readonly string[], options: PendingViewOptions): PendingView {
  const size = recentWindowSize(data.steps, options.recentWindows);
  const instructionOf = (stepId: string): string => data.steps.find((s) => s.id === stepId)?.instruction ?? "";
  return {
    request: data.task.request,
    findings: findingViewsOf(data),
    previous: [...previous],
    done: doneCalls(data.calls).map((c) => ({ instruction: instructionOf(c.stepId), call: callViewOf(c, true) })),
    attempts: lastN(attemptsSinceProgress(data.calls), size).map((c) => ({ instruction: instructionOf(c.stepId), call: failureViewOf(c) })),
    userInput: userInputViewsOf(data),
    feedback: options.feedback,
    env: envViewsOf(data),
  };
}
