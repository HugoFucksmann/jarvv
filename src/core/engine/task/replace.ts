/**
 * JARVIS Core — Reescritura del ítem fallido (doc de rediseño 01 §4.2).
 *
 * Una consulta al LLM con el ítem que falló, por qué, lo hecho (`forPending` con la lista vacía: REQUEST, STATE, USER, DONE y FAIL) y los ítems de atrás solo como contexto.
 * La respuesta es con qué reemplazar el ítem (`{"replace":[...]}`); qué hacer con ella lo decide `Plan.applyReplace`. Igual que `pending`: Qwen ya repite una vez una
 * salida inválida; si persiste, o el servicio cae, la tarea cierra `unrecoverable`.
 */

import { pendingInput } from "../shared/decisionInputs.ts";
import type { EngineEnv } from "../shared/env.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";
import type { StepFailureCause } from "../shared/outcomes.ts";
import { FAILURE_WHY } from "./plan.ts";

type ReplaceOutcome =
  | { readonly kind: "replace"; readonly items: readonly string[]; readonly tell: readonly string[] }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

export async function generateReplace(
  env: EngineEnv,
  failed: { readonly goal: string; readonly cause: StepFailureCause },
  later: readonly string[],
  priorRewrites = 0,
): Promise<ReplaceOutcome> {
  const { ctx, runtime } = env;
  const input = {
    view: pendingInput(ctx, []).view,
    failed: failed.goal,
    why: FAILURE_WHY[failed.cause],
    later,
    ...(env.state.thread === null ? {} : { thread: env.state.thread }),
    ...(priorRewrites > 0 ? { priorRewrites } : {}),
  };
  const query = await queryModel(() => env.llm.generateReplaceFromView(input, runtime.signal), pauseOf(env, "llm"));
  if (!query.ok) {
    const closure = closeOnFailure(env, null, query.failure, query.error);
    return closure.kind === "cancelled" ? { kind: "cancelled" } : { kind: "close", stopReason: closure.stopReason };
  }
  if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
  return { kind: "replace", items: query.value.replace, tell: query.value.tell ?? [] };
}
