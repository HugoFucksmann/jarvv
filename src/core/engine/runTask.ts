/**
 * JARVIS Core — Ejecución de una tarea de principio a fin (Fase 6; PLAN_FLUJO 3, 6, 7 y 9).
 *
 * `runTask` es el único que decide cuándo y cómo cierra la tarea: ejecuta los pasos (`runStep`), aplica la recuperación y llama a `finalize` una sola vez. Los topes son los
 * de la tabla única (`BUDGET`).
 *
 * Cada vuelta es un paso nuevo cuya instrucción es el primer pendiente de una lista que mantiene el código
 * (`pendingList.ts`; el modelo la genera al empezar y se le consulta de nuevo solo tras un fallo o al vaciarse). Un paso que
 * termina bien quita su ítem; un ítem nunca se abandona. Tras un paso fallido se le pide al modelo que reescriba el ítem: una reescritura DISTINTA es un intento nuevo
 * (no hereda ningún conteo); si `pending` repite exactamente el texto normalizado del ítem fallido (Decisión trabaja con temperatura 0: el mismo texto da la misma
 * respuesta, ya se sabe que fallará; salvo un reintento idéntico por ítem si el paso falló por errores de la herramienta), responde `done` o solo ítems ya cumplidos, u omite el ítem fallido y sigue con uno de los que venían detrás (que pueden depender
 * de él), la tarea cierra `no_alternatives` (`partial` si hubo efectos o llamadas aprobadas, `failed` si no). Al terminar bien el último ítem, Decisión 5 (`completion.ts`) puede cerrar `completed` sin consultar al LLM. Una lista vacía confirmada por el modelo cierra `completed` o
 * `no_alternatives`, según `canFinish()`; `max_steps` al llegar a `BUDGET.maxSteps` pasos (los `failed` cuentan); una racha de pasos `failed` SEGUIDOS (sin un paso
 * completado en el medio) por encima de `BUDGET.maxEscalations` cierra `no_alternatives`: un paso que termina bien reinicia la cuenta.
 *
 * Modo `deliberative`: es el mismo flujo con una pausa antes del primer paso, en la que el usuario revisa la primera lista (`listReview.ts`): la aprueba, la edita o le pide
 * un cambio al modelo. El resto de la tarea corre igual en los dos modos.
 *
 * Un servicio caído al generar la lista cierra con `unrecoverable`; la cancelación en cualquier punto, con `user_cancelled`. Una denegación del Guard ya no cierra la
 * tarea (falla, a lo sumo, el paso): `security_denied` queda solo para leer trazas anteriores.
 */

import { BUDGET } from "../budget.ts";
import type { StopReason, TaskContext } from "../ctx/index.ts";
import type { EngineDeps } from "../contracts.ts";
import { createEngineEnv } from "./env.ts";
import type { EngineEnv } from "./env.ts";
import { finalize } from "./finalize.ts";
import { COMPLETION_INCOMPLETE_BELOW, confirmCompletion } from "./completion.ts";
import { shadowCoverage } from "./coverageShadow.ts";
import { dependentsOf } from "./dependencies.ts";
import { answeredSinceLastCall, askRejected, askStuck, failureQuestion } from "./ask.ts";
import { escalationsExceeded, stepsExhausted } from "./limits.ts";
import type { Closing, ClosingCause } from "./finalize.ts";
import { classifyRequest, detectContinuation } from "./classify.ts";
import { reviewList } from "./listReview.ts";
import { generatePending } from "./pending.ts";
import { TaskList } from "./taskList.ts";
import { shadowRecovery } from "./recoveryShadow.ts";
import { recordEnvironment, recordInitialRecalled } from "./recalled.ts";
import type { TaskRuntime } from "./runtime.ts";
import { runStep } from "./stepLoop.ts";

const COMPLETED: Closing = { stopReason: null };
const stop = (stopReason: StopReason, cause?: ClosingCause): Closing => (cause === undefined ? { stopReason } : { stopReason, cause });
const CANCELLED = stop("user_cancelled");

/** Ejecuta la tarea hasta su cierre: estado terminal y respuesta final quedan escritos en el contexto. */
export async function runTask(ctx: TaskContext, runtime: TaskRuntime, deps: EngineDeps): Promise<void> {
  const env = createEngineEnv(ctx, runtime, deps);
  try {
    await recordEnvironment(env);
    const closing = await runTaskLoop(env);
    await finalize(env, closing);
  } finally {
    // Cancelada, fallida, parcial o con un error interno: cada proveedor cierra lo que la tarea dejó corriendo (procesos en segundo plano).
    // Completada: se conserva (pudo ser lo pedido).
    const state = ctx.task.state;
    await deps.discovery.notifyTaskEnd?.(ctx.task.id, state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "failed");
  }
}

async function runTaskLoop(env: EngineEnv): Promise<Closing> {
  const { ctx, runtime } = env;
  // La lista la mantiene el código (`taskList.ts`): el modelo la genera al empezar, el paso que termina bien quita su ítem, y solo se consulta al modelo tras un
  // fallo (reescribir el ítem) o al vaciarse (confirmar que no falta nada). Acá queda el flujo: qué consultar y cuándo cerrar.
  const list = new TaskList();
  // Los requisitos de la solicitud: la primera lista que genera el modelo (una acción con la solicitud literal no tiene libro). El cierre los usa (`engine/requirements.ts`).
  let requirements: readonly string[] | null = null;
  let firstListSeen = false;
  // Veces seguidas que la lista volvió idéntica al ítem fallido: el modelo repite lo mismo con la misma entrada, así que se vuelve a pedir con más temperatura antes de cerrar.
  let identicalRewrites = 0;
  // Preguntas de atasco hechas (`BUDGET.maxStuckQuestionsPerTask`).
  let stuckAsked = 0;
  // Preguntas tras un rechazo del usuario hechas (`BUDGET.maxRejectionQuestionsPerTask`).
  let rejectionAsked = 0;

  // Una vez aceptada la primera lista, el libro de requisitos guarda sus ítems (una acción con la solicitud literal no tiene libro) y la sombra de cobertura registra si cubre el pedido.
  const acceptFirstList = async (): Promise<void> => {
    if (list.pending.length >= 2) requirements = [...list.pending];
    await shadowCoverage(env, list.pending); // modo sombra: registra si la lista cubre el pedido, no actúa
  };

  // Modo `deliberative`: el usuario revisa la lista antes del primer paso. `null` si la tarea sigue (la lista queda con lo que aprobó); si no, cómo cierra.
  const reviewFirstList = async (): Promise<Closing | null> => {
    if (ctx.task.mode !== "deliberative") return null;
    const reviewed = await reviewList(env, list.pending);
    if (reviewed.kind === "cancelled") return CANCELLED;
    if (reviewed.kind === "close") return stop(reviewed.stopReason);
    list.seed(reviewed.list);
    return null;
  };

  // Cierre con la lista vacía (inicio o confirmación D5): decide `canFinish()`.
  const finishEmpty = (closure: "completed" | "no_alternatives" | null): Closing =>
    closure !== "completed" ? stop("no_alternatives", "nothing_left") : COMPLETED;

  // D0: una consulta de decisión sobre la solicitud antes de `pending`. Charla: sin llamadas, la tarea cierra completada y la respuesta final contesta (hoy cuesta
  // dos consultas a `pending`). Una acción: la lista es la solicitud literal y el paso la recibe sin reescritura. Varias acciones, o una respuesta de D0 que no sirve (inválida o desborde): el flujo de siempre. Con el modelo de decisión no disponible rige la pausa (`queryModel`) y, agotada, la tarea cierra.
  // Hilo: si el pedido continúa la tarea anterior («guardalo en un md»), esa tarea entra a `pending`, a los argumentos y a la respuesta final. Con hilo, una acción no toma
  // el atajo (la solicitud literal dice «eso»): `pending` la reescribe con la tarea anterior a la vista. Una charla sí cierra directo: la respuesta final ve el hilo.
  const continuation = await detectContinuation(env);
  if (continuation.kind === "cancelled") return CANCELLED;
  if (continuation.kind === "close") return stop(continuation.stopReason);
  env.state.thread = continuation.previous;
  await recordInitialRecalled(env);
  if (runtime.cancelled) return CANCELLED;
  const classification = await classifyRequest(env);
  if (classification.kind === "cancelled") return CANCELLED;
  if (classification.kind === "close") return stop(classification.stopReason);
  const first = classification.first;
  if (first === "chat") return COMPLETED;
  if (first === "single" && env.state.thread === null) {
    list.seed([ctx.task.request]);
    const reviewed = await reviewFirstList();
    if (reviewed !== null) return reviewed;
    if (list.pending.length >= 2) await acceptFirstList();
  }

  for (;;) {
    if (runtime.cancelled) return CANCELLED;
    if (stepsExhausted(ctx)) return stop("max_steps");

    if (list.needsModel) {
      // Lo que Decisión 5 dijo justo antes de esta consulta (si fue ella la que la provocó); se consume acá para que no valga en una consulta posterior.
      const completionBefore = env.state.lastCompletion;
      env.state.lastCompletion = null;
      // La primera lista de una tarea deliberative la va a revisar el usuario: se genera con razonamiento breve.
      const next = await generatePending(env, list.pending, { priorRewrites: identicalRewrites, thinking: !firstListSeen && ctx.task.mode === "deliberative" });
      switch (next.kind) {
        case "next":
          {
            let transition = list.applyModelList(next.list, completionBefore !== null && completionBefore < COMPLETION_INCOMPLETE_BELOW);
            // El modelo omitió el ítem fallido y siguió con los de atrás: si estos no lo necesitan, el ítem se difiere detrás de ellos en lugar de cerrar la tarea.
            if (transition === "skips_failed_item" && list.failedItem !== null && list.canDefer) {
              const dependent = await dependentsOf(env, list.failedItem, list.laterItems);
              if (runtime.cancelled) return CANCELLED;
              if (dependent !== null && list.deferFailed(dependent)) transition = "accepted";
            }
            if (transition === "identical_rewrite" && identicalRewrites < BUDGET.maxListRewriteRetries) {
              identicalRewrites++;
              continue;
            }
            if (transition !== "accepted" && transition !== "identical_retry") return stop("no_alternatives", transition);
            identicalRewrites = 0;
            if (!firstListSeen) {
              firstListSeen = true;
              const reviewed = await reviewFirstList();
              if (reviewed !== null) return reviewed;
              await acceptFirstList();
            }
          }
          break;
        case "done":
          if (list.applyModelDone() === "rejected") return stop("no_alternatives", "empty_list_rejected");
          if (list.isEmpty) return finishEmpty(next.closure);
          break;
        case "close":
          return stop(next.stopReason);
        case "cancelled":
          return CANCELLED;
      }
      if (list.isEmpty) return finishEmpty(ctx.canFinish());
      list.modelAnswered();
    }

    const outcome = await runStep(env, list.head);
    switch (outcome.kind) {
      case "completed": {
        list.completeHead();
        if (list.isEmpty) {
          // Hecho todo lo previsto: Decisión 5 dice si la solicitud está cumplida (cierra sin llamar al LLM)
          // y, si no lo asegura, se confirma con el LLM que no falta nada.
          const completion = await confirmCompletion(env, requirements === null ? null : { requirements, canReopen: list.canReopen });
          if (completion.kind === "complete") return completion.by === "list_coverage" ? { stopReason: null, cause: "list_covered" } : COMPLETED;
          if (completion.kind === "cancelled") return CANCELLED;
          if (completion.kind === "close") return stop(completion.stopReason);
          // El libro de requisitos halló qué falta: esos pasos entran a la lista sin pasar por el modelo de pendientes.
          if (completion.gaps !== undefined && list.reopenWith(completion.gaps)) continue;
          list.askModelToConfirm();
        }
        continue;
      }
      case "failed":
        // Una racha de pasos fallidos sin ningún paso completado en el medio agota la recuperación (`BUDGET.maxEscalations`). Antes de eso, se reescribe el ítem; si el
        // modelo lo repite idéntico, se cierra (`applyModelList`).
        if (escalationsExceeded(ctx)) return stop("no_alternatives", "failure_streak");
        await shadowRecovery(env, list.pending, outcome.cause); // modo sombra: registra qué haría `recovery`, no actúa
        {
          // Un paso atascado por un dato que falta (`repeat_blocked` o `call_cap` con la última llamada en `info_missing`) no se resuelve reescribiendo el ítem: la tarea se pausa una vez y le pregunta al usuario cómo seguir. La
          // respuesta entra como entrada del usuario y no cierra nada; sin respuesta (cancelación) la tarea termina. Si el usuario ya intervino desde la última llamada del paso
          // (la pregunta previa al tope de llamadas) no se le repite.
          // Lo mismo tras un rechazo del usuario (`user_rejected`): el diálogo de aprobación no trae motivo, y sin saber qué no le gustó el modelo repite la misma operación (que el
          // sistema bloquea como «ya rechazada»). Se le pregunta una vez qué cambiar.
          const stuckStep = ctx.find("steps", {}).at(-1);
          let answered = false;
          const question = stuckStep === undefined ? null : failureQuestion(ctx, stuckStep.id, outcome.cause);
          if (stuckStep !== undefined && question !== null) {
            answered = answeredSinceLastCall(ctx, stuckStep.id);
            const withinBudget = question === "stuck" ? stuckAsked < BUDGET.maxStuckQuestionsPerTask : rejectionAsked < BUDGET.maxRejectionQuestionsPerTask;
            if (!answered && withinBudget) {
              if (question === "stuck") stuckAsked++;
              else rejectionAsked++;
              const asked = await (question === "stuck" ? askStuck(env, stuckStep.id) : askRejected(env, stuckStep.id));
              if (asked.kind === "cancelled") return CANCELLED;
              if (asked.kind === "close") return stop(asked.stopReason);
              answered = true;
            }
          }
          list.failHead(outcome.cause, answered);
        }
        continue;
      case "close":
        return stop(outcome.stopReason);
      case "cancelled":
        return CANCELLED;
    }
  }
}
