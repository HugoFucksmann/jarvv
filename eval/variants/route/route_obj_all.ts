/**
 * eval/variants/route/route_obj_all.ts
 *
 * Route (D1): encabezado V2, pregunta por objeto con la regla de la terminal, y criterios por objeto.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { HEADER_V2, OBJECT_CRITERIA, OBJECT_QUESTION, TERMINAL_RULE } from "../../exp/route_texts.ts";
import { briefDone, list, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const buildRouteChoice = (data: RouteDecisionInput) =>
  withState(
    data,
    ({ req, step, expected }) => [
      HEADER_V2,
      req === null ? null : `Full request (background only): ${req}`,
      list("Already done", briefDone(data.done)),
      `Current step (route THIS step): ${step}`,
      expected,
    ],
    { instructions: `${OBJECT_QUESTION} ${TERMINAL_RULE}`, criteria: OBJECT_CRITERIA },
  );

const route_obj_all: Variant = {
  name: "route_obj_all",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_obj_all;
