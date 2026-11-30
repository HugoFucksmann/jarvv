/**
 * `forRoute` (sección 8.3): Decisión 1 y Decisión 2. Lleva la solicitud, el paso actual y los intentos de ese paso, lo
 * hecho y el último resultado, la entrada del usuario y los hechos de entorno. Con `options.route` (Decisión 2)
 * los intentos se filtran a la ruta elegida.
 */

import { attemptCalls, doneCalls, lastN, lastResultOf, recentWindowSize } from "../derive.ts";
import { currentOf } from "../query.ts";
import type { ContextData } from "../types.ts";
import { callViewOf, envViewsOf, lineViewOf, stepViewOf, userInputViewsOf } from "./shared.ts";
import type { RouteView, RouteViewOptions } from "./types.ts";

export function buildRouteView(data: ContextData, options: RouteViewOptions): RouteView {
  const size = recentWindowSize(data.steps, options.recentWindows);
  const step = currentOf(data).step;

  // Los intentos son los del paso actual (ninguno si todavía no hay paso).
  let attempts = step === null ? [] : attemptCalls(data.calls, step.id);
  if (options.route !== undefined) attempts = attempts.filter((c) => c.route === options.route);

  const last = lastResultOf(data.calls);
  return {
    request: data.task.request,
    step: step === null ? null : stepViewOf(step),
    lastResult: last === null ? null : callViewOf(last, false),
    done: doneCalls(data.calls).filter((c) => c.id !== last?.id).map(lineViewOf),
    // El último intento lleva su resumen (el porqué del fallo); los anteriores, solo la línea `L`.
    attempts: lastN(attempts, size).map((c, i, all) => (i === all.length - 1 ? callViewOf(c, false) : lineViewOf(c))),
    userInput: userInputViewsOf(data),
    env: envViewsOf(data),
  };
}
