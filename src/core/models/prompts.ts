/**
 * JARVIS Core — Punto de entrada histórico de los prompts.
 *
 * Los textos viven en `models/prompts/` (`decision.ts`, `generative.ts`, `shared.ts`). Este archivo solo los reexporta para que sigan andando los
 * imports anteriores a esa división (`eval/core/contract.ts`, las pruebas del eval y las variantes guardadas en `eval/variants/`). Código nuevo:
 * importar del módulo concreto.
 */

export type { DecisionInput } from "./prompts/decision.ts";
export { briefDone, DECISION_PROMPTS, DELIVERED_LEVELS, ROUTE_HEADER, ROUTE_OBJECTS, ROUTE_QUESTION } from "./prompts/decision.ts";
export { join, PROMPTS, retryNote } from "./prompts/generative.ts";
export { safe, shortDesc } from "./prompts/shared.ts";
