/**
 * eval/variants/route/route_hdr2.ts
 *
 * Route (D1): encabezado que define cada clave por lo que NO es (fondo y trabajo terminado); pregunta y criterios de producción.
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { HEADER_V2 } from "../../exp/route_texts.ts";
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
    {  },
  );

const route_hdr2: Variant = {
  name: "route_hdr2",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_hdr2;
