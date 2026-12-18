/**
 * JARVIS Core — Ejecución de una tarea de principio a fin.
 *
 * `runTask` es el único que decide cuándo y cómo cierra la tarea: ejecuta los pasos (`runStep`), aplica la recuperación y llama a `finalize` una sola vez. Los topes son los
 * de la tabla única (`BUDGET`).
 *
 * Cada vuelta es un paso nuevo cuya instrucción es el ítem de adelante del plan (`plan.ts`, sección `plan` del contexto). El modelo genera la primera lista al
 * empezar (`pending`) y se le consulta de nuevo al vaciarse, para confirmar que no falta nada. Un paso que termina bien cumple su ítem (`done`). Tras un paso fallido
 * el modelo reescribe SOLO ese ítem (`replace.ts`), viendo los de atrás sin poder tocarlos: la reescritura ocupa su lugar y los de atrás quedan igual. Una reescritura
 * distinta es un intento nuevo (no hereda ningún conteo); una idéntica al texto normalizado del fallido se vuelve a pedir una vez y después cierra `no_alternatives`
 * (salvo un reintento idéntico por ítem tras `tool_failed`, `review_rejected` en el primer fallo o una respuesta del usuario). Una reescritura vacía dice que el
 * ítem no se puede hacer: se abandona (`gave_up`) y caen con él los de atrás que necesitan su resultado (`dependencies.ts`); los independientes siguen y la tarea
 * cierra `partial` si quedó algo abandonado. Al terminar bien el último ítem, Decisión 5 (`completion.ts`) puede cerrar `completed` sin consultar al LLM; un plan
 * vacío confirmado por el modelo cierra `completed` o `no_alternatives`, según `canFinish()`; `max_steps` al llegar a `BUDGET.maxSteps` pasos (los `failed`
 * cuentan); una racha de pasos `failed` SEGUIDOS por encima de `BUDGET.maxEscalations` cierra `no_alternatives`: un paso que termina bien reinicia la cuenta.
 *
 * Modo `deliberative`: es el mismo flujo con una pausa antes del primer paso, en la que el usuario revisa la primera lista (`listReview.ts`): la aprueba, la edita o le pide
 * un cambio al modelo. El resto de la tarea corre igual en los dos modos.
 *
 * Un servicio caído al generar la lista cierra con `unrecoverable`; la cancelación en cualquier punto, con `user_cancelled`. Una denegación del Guard no cierra la
 * tarea: falla, a lo sumo, el paso.
 */

import { DELIVER_RULE } from "../call/deliver.ts";
import { BUDGET } from "../../budget.ts";
import type { StopReason, TaskContext } from "../../ctx/index.ts";
import type { EngineDeps } from "../../contracts.ts";
import { createEngineEnv } from "../shared/env.ts";
import type { EngineEnv } from "../shared/env.ts";
import { finalize } from "./finalize.ts";
import { zoneOf } from "../../decisionPoints.ts";
import { confirmCompletion } from "./completion.ts";
import { measureListCoverage } from "./listCoverage.ts";
import { dependentsOf } from "./dependencies.ts";
import { answeredSinceLastCall, askStuck, stalledOnMissingInfo } from "../shared/ask.ts";
import { escalationsExceeded, isStall, stepsExhausted } from "../shared/limits.ts";
import type { Closing, ClosingCause } from "./finalize.ts";
import { classifyRequest, detectContinuation } from "./classify.ts";
import { reviewList } from "./listReview.ts";
import { generatePending } from "./pending.ts";
import { Plan } from "./plan.ts";
import { generateReplace } from "./replace.ts";
import { classifyItems } from "./itemKind.ts";
import { applyNotes } from "./mailbox.ts";
import { recordEnvironment, recordInitialRecalled } from "../shared/recalled.ts";
import type { TaskRuntime } from "../shared/runtime.ts";
import { runStep } from "./stepLoop.ts";
import type { TaskQuestions } from "./stepLoop.ts";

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
    await deps.registry.notifyTaskEnd?.(ctx.task.id, state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "failed");
  }
}

async function runTaskLoop(env: EngineEnv): Promise<Closing> {
  const { ctx, runtime } = env;
  // El plan vive en el contexto (`plan.ts`): el modelo genera la primera lista, el paso que termina bien cumple su ítem, y tras un fallo el modelo solo reescribe ese ítem
  // (`replace`). Acá queda el flujo: qué consultar y cuándo cerrar.
  const plan = new Plan(ctx);
  let firstListSeen = false;
  // Veces seguidas que la reescritura repitió el ítem fallido: se vuelve a pedir con más temperatura antes de cerrar.
  let identicalRewrites = 0;
  // Preguntas con tope por tarea: de atasco (`BUDGET.maxStuckQuestionsPerTask`, las hace esta función) y tras un rechazo del usuario
  // (`BUDGET.maxRejectionQuestionsPerTask`, las hace el paso enseguida: escalera de recuperación, doc 02).
  const questions: TaskQuestions = { stuck: 0, rejection: 0 };

  // Una vez aceptada la primera lista, se mide si cubre el pedido (con eso y la evidencia del plan, el cierre no consulta a Decisión 5).
  const acceptFirstList = async (): Promise<void> => {
    await measureListCoverage(env, plan.pending); // mide si la lista cubre el pedido; no cambia el plan
  };

  // Modo `deliberative`: el usuario revisa la lista antes del primer paso. `null` si la tarea sigue (el plan queda con lo que aprobó); si no, cómo cierra.
  const reviewFirstList = async (): Promise<Closing | null> => {
    if (ctx.task.mode !== "deliberative") return null;
    const reviewed = await reviewList(env, plan.pending);
    if (reviewed.kind === "cancelled") return CANCELLED;
    if (reviewed.kind === "close") return stop(reviewed.stopReason);
    await classifyItems(env, plan.applyUserReview(reviewed.list));
    return null;
  };

  // Cierre con el plan vacío. Un ítem abandonado (no por el usuario) deja la tarea `partial`; si no, decide `canFinish()`.
  const finishEmpty = (closure: "completed" | "no_alternatives" | null): Closing => {
    if (plan.droppedByFailure.length > 0) return stop("no_alternatives", "items_dropped");
    return closure !== "completed" ? stop("no_alternatives", "nothing_left") : COMPLETED;
  };

  // D0: una consulta de decisión sobre la solicitud antes de `pending`. Charla: sin llamadas, la tarea cierra completada y la respuesta final contesta. Una acción: el plan es
  // la solicitud literal. Varias acciones, o una respuesta de D0 que no sirve: el flujo de siempre. Con el modelo de decisión no disponible rige la pausa y, agotada, la tarea cierra.
  // Hilo: si el pedido continúa la tarea anterior, esa tarea entra a `pending`, a los argumentos y a la respuesta final. Con hilo, una acción no toma el atajo.
  const continuation = await detectContinuation(env);
  if (continuation.kind === "cancelled") return CANCELLED;
  if (continuation.kind === "close") return stop(continuation.stopReason);
  env.state.thread = continuation.previous;
  await recordInitialRecalled(env);
  if (runtime.cancelled) return CANCELLED;
  // Seguir una tarea cortada por un reinicio: el plan es lo que faltaba de la vieja, sin D0 ni lista nueva.
  const seeded = env.deps.seedItems ?? [];
  if (seeded.length > 0) {
    firstListSeen = true;
    await classifyItems(env, plan.seed(seeded, "user"));
  }
  const classification = seeded.length > 0 ? ({ kind: "classified", first: null } as const) : await classifyRequest(env);
  if (classification.kind === "cancelled") return CANCELLED;
  if (classification.kind === "close") return stop(classification.stopReason);
  const first = classification.first;
  if (first === "chat") return COMPLETED;
  if (first === "single" && env.state.thread === null) {
    firstListSeen = true;
    await classifyItems(env, plan.seed([ctx.task.request], "literal"));
    const reviewed = await reviewFirstList();
    if (reviewed !== null) return reviewed;
    if (plan.pending.length >= 2) await acceptFirstList();
  }

  /** Hecho todo lo previsto: cierra, o deja el plan reabierto (`null`) para seguir. */
  const afterLastItem = async (): Promise<Closing | null> => {
    if (plan.droppedByFailure.length > 0) return finishEmpty(ctx.canFinish());
    // Decisión 5 dice si la solicitud está cumplida (cierra sin llamar al LLM) y, si no lo asegura, se confirma con el LLM que no falta nada.
    const completion = await confirmCompletion(env, plan.canReopen);
    if (completion.kind === "complete") return completion.by === "list_coverage" ? { stopReason: null, cause: "list_covered" } : COMPLETED;
    if (completion.kind === "cancelled") return CANCELLED;
    if (completion.kind === "close") return stop(completion.stopReason);
    // El libro de requisitos halló qué falta: esos ítems entran al plan sin pasar por el modelo de pendientes.
    if (completion.gaps !== undefined) {
      const reopened = plan.reopenWith(completion.gaps, DELIVER_RULE, completion.rechecks ?? []);
      if (reopened.length > 0) {
        await classifyItems(env, reopened);
        return null;
      }
    }
    plan.askModelToConfirm();
    return null;
  };

  for (;;) {
    if (runtime.cancelled) return CANCELLED;
    // Límite de ítem: las notas del buzón replantean lo pendiente antes de elegir el próximo (doc de rediseño 05 §4).
    if (runtime.hasNotes && !(await applyNotes(env, plan))) return CANCELLED;
    if (stepsExhausted(ctx)) return stop("max_steps");

    // Tras un paso fallido: el modelo reescribe solo ese ítem.
    const failed = plan.failedItem;
    if (failed !== undefined) {
      const replaced = await generateReplace(env, { goal: failed.goal, cause: plan.failureCause ?? "verify_rejected" }, plan.laterItems.map((item) => item.goal), identicalRewrites);
      if (replaced.kind === "cancelled") return CANCELLED;
      if (replaced.kind === "close") return stop(replaced.stopReason);
      const transition = plan.applyReplace(replaced.items);
      // Lo que la reescritura separó como mensaje al usuario («el archivo no existe»): no es un paso, lo dice la respuesta final.
      plan.tell(replaced.tell, failed.id);
      if (transition === "identical_rewrite") {
        if (identicalRewrites < BUDGET.maxListRewriteRetries) {
          identicalRewrites++;
          continue;
        }
        return stop("no_alternatives", "identical_rewrite");
      }
      identicalRewrites = 0;
      if (transition === "gave_up") {
        // El ítem no se puede hacer: cae con los que lo necesitan (Decisión juzga cuáles) y siguen los demás.
        const later = plan.laterItems;
        const dependent = await dependentsOf(env, failed.goal, later.map((item) => item.goal));
        if (runtime.cancelled) return CANCELLED;
        plan.giveUp(dependent);
        if (plan.isEmpty) return finishEmpty(ctx.canFinish());
      } else {
        await classifyItems(env, plan.items.filter((item) => item.state === "pending" && item.origin.of === failed.id).map((item) => item.id));
      }
      continue;
    }

    if (plan.needsModel) {
      // Lo que Decisión 5 dijo justo antes de esta consulta (si fue ella la que la provocó); se consume acá para que no valga en una consulta posterior.
      const completionBefore = env.state.lastCompletion;
      env.state.lastCompletion = null;
      // La primera lista de una tarea deliberative la va a revisar el usuario: se genera con razonamiento breve.
      const next = await generatePending(env, plan.pending, { thinking: !firstListSeen && ctx.task.mode === "deliberative", actionable: first === "multi" || first === "single" });
      switch (next.kind) {
        case "next": {
          const added = plan.acceptModelList(next.list, completionBefore !== null && zoneOf("completion", completionBefore) === "reject");
          plan.tell(next.tell);
          await classifyItems(env, added);
          if (!firstListSeen) {
            firstListSeen = true;
            const reviewed = await reviewFirstList();
            if (reviewed !== null) return reviewed;
            await acceptFirstList();
          }
          break;
        }
        case "done":
          plan.tell(next.tell);
          return finishEmpty(next.closure);
        case "close":
          return stop(next.stopReason);
        case "cancelled":
          return CANCELLED;
      }
      if (plan.isEmpty) return finishEmpty(ctx.canFinish());
      plan.modelAnswered();
    }

    const item = plan.head;
    if (item === undefined) return finishEmpty(ctx.canFinish());
    plan.start(item);
    const outcome = await runStep(env, item.goal, item.id, questions);
    switch (outcome.kind) {
      case "completed": {
        plan.complete(item);
        if (plan.isEmpty) {
          const closed = await afterLastItem();
          if (closed !== null) return closed;
        }
        continue;
      }
      case "failed":
        // Una racha de pasos fallidos sin ningún paso completado en el medio agota la recuperación (`BUDGET.maxEscalations`).
        if (escalationsExceeded(ctx)) {
          plan.fail(item, outcome.cause, false);
          return stop("no_alternatives", "failure_streak");
        }
        {
          // Tabla B (doc 02 §4): un paso atascado por un dato que falta pausa la tarea una vez y le pregunta al usuario cómo seguir. La respuesta entra como entrada del
          // usuario y no cierra nada. Si el usuario ya intervino desde la última llamada del paso (p. ej. respondió tras un rechazo) no se le repite.
          const stuckStep = ctx.find("steps", {}).at(-1);
          let answered = stuckStep !== undefined && answeredSinceLastCall(ctx, stuckStep.id);
          if (stuckStep !== undefined && !answered && isStall(outcome.cause) && stalledOnMissingInfo(ctx, stuckStep.id)) {
            if (questions.stuck < BUDGET.maxStuckQuestionsPerTask) {
              questions.stuck++;
              const asked = await askStuck(env, stuckStep.id);
              if (asked.kind === "cancelled") return CANCELLED;
              if (asked.kind === "close") return stop(asked.stopReason);
              answered = true;
            }
          }
          plan.fail(item, outcome.cause, answered);
        }
        continue;
      case "close":
        return stop(outcome.stopReason);
      case "cancelled":
        return CANCELLED;
    }
  }
}
