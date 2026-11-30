/**
 * eval/variants/route/route_slim.ts
 *
 * Route (D1): estado reducido con las etiquetas de producción. Request, Step y lo hecho en una lista breve (`ruta/herramienta`); sin intentos, entrada del usuario ni entorno.
 * Mide solo el efecto de quitar ruido.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { briefDone, list, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const buildRouteChoice = (data: RouteDecisionInput) =>
  withState(data, ({ req, step, expected }) => [req === null ? null : `Request: ${req}`, `Step: ${step}`, expected, list("Done", briefDone(data.done))]);

const route_slim: Variant = {
  name: "route_slim",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_slim;
