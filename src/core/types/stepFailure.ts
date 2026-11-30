/**
 * Por qué un paso quedó `failed` (la recuperación —reescribir el ítem— la resuelve `runTask`). Vive en `types/` porque los contratos de los modelos
 * (`contracts.ts`) la nombran y no deben importar del motor; `engine/shared/outcomes.ts` la reexporta.
 */

export const STEP_FAILURE_CAUSES = ["call_cap", "repeat_blocked", "review_rejected", "verify_rejected", "tool_failed", "user_rejected", "denied", "no_tools"] as const;
export type StepFailureCause = (typeof STEP_FAILURE_CAUSES)[number];
