/**
 * JARVIS Core — Prompts del modelo de decisión (d3): D0, continuación, ruta, herramienta, revisión de argumentos, verificación, cierre y las consultas del libro
 * de requisitos, dependencias, lecturas y cobertura. Cada constructor devuelve el `state` y las `questions` que se le envían al modelo.
 * Los prompts del modelo generativo están en `generative.ts`.
 */

import { SESSION_PROMPTS } from "./decisionSession.ts";
import { PLAN_PROMPTS } from "./decisionPlan.ts";
import { ACTION_PROMPTS } from "./decisionAction.ts";
export { briefDone, DELIVERED_LEVELS, ROUTE_HEADER, ROUTE_OBJECTS, ROUTE_QUESTION } from "./decisionShared.ts";

/** Las preguntas de cada punto de decisión, por grupo: la sesión, el plan de la tarea y las acciones de cada paso. */
export const DECISION_PROMPTS = { ...SESSION_PROMPTS, ...PLAN_PROMPTS, ...ACTION_PROMPTS };
export type { DecisionInput } from "./decisionShared.ts";
