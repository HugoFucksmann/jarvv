/**
 * eval/variants/route/route_obj_q.ts
 *
 * Route (D1): encabezado de route_header; pregunta general «qué objeto toca el paso» y criterios por objeto.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { HEADER_V1, OBJECT_CRITERIA, OBJECT_QUESTION } from "../../exp/route_texts.ts";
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
    { instructions: OBJECT_QUESTION, criteria: OBJECT_CRITERIA },
  );

const route_obj_q: Variant = {
  name: "route_obj_q",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_obj_q;
