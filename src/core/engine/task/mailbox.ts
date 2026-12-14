/**
 * JARVIS Core — Buzón de correcciones (doc de rediseño 05 §4).
 *
 * Una nota que el usuario escribe con la tarea en curso no interrumpe lo que está en vuelo. `TaskManager.note` la deja en el buzón del runtime y como hecho `note_<n>` del
 * paso en curso (así el próximo intento de argumentos ya la ve); si todavía no hay paso, el hecho se escribe al abrir el primero. En el próximo límite de ítem, `applyNotes` le pide al generativo que reescriba lo
 * pendiente con la nota (`{"remaining":[...]}`) y el plan reemplaza solo eso: lo hecho no se toca, sus efectos ya ocurrieron.
 *
 * Si el replanteo falla (el modelo no responde o no hay `generateReplan`), el plan queda como estaba: la nota sigue a la vista como entrada del usuario.
 */

import { BUDGET } from "../../budget.ts";
import type { TaskContext } from "../../ctx/index.ts";
import { NOTE_FACT_PREFIX, notesWritten } from "../../ctx/index.ts";
import { errorMessage } from "../../utils.ts";
import type { EngineEnv } from "../shared/env.ts";
import { pauseOf, queryModel } from "../shared/failures.ts";
import { classifyItems } from "./itemKind.ts";
import type { Plan } from "./plan.ts";

/** Una nota como hecho `note_<n>` del paso `stepId`: la ven el generativo (como entrada del usuario) y el encargo a un agente. */
export function writeNoteFact(ctx: TaskContext, text: string, stepId: string): void {
  const key = `${NOTE_FACT_PREFIX}${notesWritten(ctx.snapshot().facts) + 1}`;
  const clipped = text.length > BUDGET.factValueMax ? `${text.slice(0, BUDGET.factValueMax - 1)}…` : text;
  ctx.apply({ op: "set", target: `facts.${key}`, value: { value: clipped, stepId } });
}

/** Aplica las notas del buzón al plan. `false` si la tarea se canceló mientras tanto. */
export async function applyNotes(env: EngineEnv, plan: Plan): Promise<boolean> {
  const { ctx, runtime } = env;
  const notes = runtime.takeNotes();
  if (notes.length === 0) return true;
  const replan = env.llm.generateReplan?.bind(env.llm);
  if (replan === undefined) return true;
  const input = {
    request: ctx.task.request,
    done: plan.items.filter((item) => item.state === "done").map((item) => item.goal),
    remaining: plan.items.filter((item) => item.state === "pending").map((item) => item.goal),
    note: notes.join("\n"),
  };
  const query = await queryModel(() => replan(input, runtime.signal), pauseOf(env, "llm"));
  if (runtime.cancelled || ctx.isClosed()) return false;
  if (!query.ok) {
    console.warn(`[Engine] replanteo por nota sin respuesta (${query.failure}: ${errorMessage(query.error)}); el plan sigue igual y la nota queda a la vista.`);
    return true;
  }
  // Con nada pendiente y nada nuevo, el plan sigue su curso (el modelo de pendientes ve la nota como entrada del usuario).
  if (input.remaining.length === 0 && query.value.remaining.length === 0) return true;
  const added = plan.applyNote(query.value.remaining);
  await classifyItems(env, added);
  return !runtime.cancelled;
}
