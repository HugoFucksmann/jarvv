/**
 * eval/variants/route/route_header.ts
 *
 * Route (D1): como `route_slim_labels` más una línea inicial que dice qué es cada clave (el «system prompt» dentro del estado: el payload de la decisión solo tiene `state` y `questions`).
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { briefDone, list, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const HEADER = "You route ONE step of a larger task. The full request is only background. The already done list is finished work. Choose the route for the current step only.";

const buildRouteChoice = (data: RouteDecisionInput) =>
  withState(data, ({ req, step, expected }) => [
    HEADER,
    req === null ? null : `Full request (background only): ${req}`,
    list("Already done", briefDone(data.done)),
    `Current step (route THIS step): ${step}`,
    expected,
  ]);

const route_header: Variant = {
  name: "route_header",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_header;
