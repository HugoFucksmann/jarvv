/**
 * eval/variants/route/route_slim_labels.ts
 *
 * Route (D1): estado reducido y etiquetado. La solicitud completa como contexto, lo ya hecho en una lista breve y, al final (pegado a la pregunta), el paso actual.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { briefDone, list, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const buildRouteChoice = (data: RouteDecisionInput) =>
  withState(data, ({ req, step, expected }) => [
    req === null ? null : `Full request (background only): ${req}`,
    list("Already done", briefDone(data.done)),
    `Current step (route THIS step): ${step}`,
    expected,
  ]);

const route_slim_labels: Variant = {
  name: "route_slim_labels",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_slim_labels;
