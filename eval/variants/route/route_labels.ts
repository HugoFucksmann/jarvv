/**
 * eval/variants/route/route_labels.ts
 *
 * Route (D1): etiquetas `Full request (background only)` y `Current step (route THIS step)`; el resto del estado como producción. Mide solo el efecto de nombrar cada clave.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { prodTail, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const buildRouteChoice = (data: RouteDecisionInput) =>
  withState(data, ({ req, step, expected }) => [
    req === null ? null : `Full request (background only): ${req}`,
    `Current step (route THIS step): ${step}`,
    expected,
    ...prodTail(data),
  ]);

const route_labels: Variant = {
  name: "route_labels",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_labels;
