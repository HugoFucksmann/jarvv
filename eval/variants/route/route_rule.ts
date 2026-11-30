/**
 * eval/variants/route/route_rule.ts
 *
 * Route (D1): encabezado de route_header; la pregunta de producción cambia por una regla comprobable en el texto del paso (si nombra la terminal, PowerShell o un comando, es terminal).
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { HEADER_V1, TERMINAL_RULE } from "../../exp/route_texts.ts";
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
    { instructions: `Where should this step run? ${TERMINAL_RULE} Otherwise choose the description that matches what the step acts on.` },
  );

const route_rule: Variant = {
  name: "route_rule",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_rule;
