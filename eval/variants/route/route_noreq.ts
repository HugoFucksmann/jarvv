/**
 * eval/variants/route/route_noreq.ts
 *
 * Route (D1): sin la línea `Request`; solo el paso y el resto del estado de producción. Mide el costo de quitarla (la prueba histórica la agregó: 23/26 contra 11/26 en pedidos con terminal explícita).
 */

import type { RouteDecisionInput } from "../../../src/core/contracts.ts";
import { prodTail, withState } from "../../exp/route_state.ts";
import type { Variant } from "../../core/variants/types.ts";

const buildRouteChoice = (data: RouteDecisionInput) => withState(data, ({ step, expected }) => [`Step: ${step}`, expected, ...prodTail(data)]);

const route_noreq: Variant = {
  name: "route_noreq",
  mode: "prompt",
  prompts: { DECISION_PROMPTS: { buildRouteChoice } },
};
export default route_noreq;
