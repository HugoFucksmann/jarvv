/**
 * eval/variants/route/route_obj_crit.ts
 *
 * Route (D1): encabezado de route_header y pregunta de producción; solo los criterios pasan a describir el objeto sobre el que actúa el paso.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { HEADER_V1, OBJECT_CRITERIA } from "../../exp/route_texts.ts";
import { briefDone, list, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const buildRouteChoice = (data: RouteDecisionInput) =>
  withState(
    data,
    ({ req, step, expected }) => [
      HEADER_V1,
      req === null ? null : `Full request (background only): ${req}`,
      list("Already done", briefDone(data.done)),
      `Current step (route THIS step): ${step}`,
      expected,
    ],
    { criteria: OBJECT_CRITERIA },
  );

const route_obj_crit: Variant = {
  name: "route_obj_crit",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_obj_crit;
