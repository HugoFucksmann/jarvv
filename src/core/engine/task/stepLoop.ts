/**
 * JARVIS Core — Bucle de un paso (`runStep`).
 *
 * Ciclo de vida: el paso se CREA en `running` con el primer pendiente como instrucción, ANTES de consultar a Decisión 1. Termina `completed` cuando una llamada queda
 * `approved` (o cuando el anti-bucle bloquea una llamada idéntica a una ya aprobada: lo pedido ya está hecho) y `failed` cuando la escalera de recuperación llega al ítem
 * (R4), al agotar un tope de protección o sin opciones (`no_tools`). La recuperación del ítem (reescribirlo) es de `runTask`.
 *
 * **Escalera de recuperación** (`engine/shared/recovery.ts`, doc de rediseño 02): cada vuelta le pregunta a `nextAttempt` desde dónde retomar. El primer intento y R3
 * consultan a Decisión 1 (R3 sin las rutas que ya fallaron); R2 fija la ruta y saca de D2 las herramientas que fallaron; R0 y R1 fijan ruta y herramienta y solo se
 * rehacen los argumentos. Si la ruta fija se queda sin herramientas, el intento sube a R3.
 *
 * **Topes de protección** (`checkStepLimits`): rechazos del usuario, denegaciones, ejecuciones e intentos. Los de calidad (repeticiones, rechazos de la revisión y de la
 * verificación, errores de la herramienta) los absorbe la escalera.
 *
 * **El usuario (R5)**: se le pregunta aquí cuando la revisión registra `info_missing` (`BUDGET.maxQuestionsPerStep`), cuando una llamada queda `waiting_input` (un proceso
 * que pide una respuesta, `BUDGET.maxProcessPromptsPerStep`), cuando rechaza una operación (enseguida, con la operación a la vista: «¿qué cambio?»,
 * `BUDGET.maxRejectionQuestionsPerTask`) y cuando el paso llegaría al tope de llamadas. La respuesta queda como hecho `answer_<stepId>_<n>` y el bucle sigue.
 *
 * Esta función NUNCA llama a `finish` ni escribe `result`: devuelve un `StepOutcome`. Ante un cierre, el paso queda como estaba.
 */

import { EXECUTABLE_ROUTES } from "../../types/routes.ts";
import { routeInput, routeViewOptions } from "../shared/decisionInputs.ts";
import { askRejected, askStuck, askUser, canAskProcessPrompt, canAskUser, processAnswerSuffix, processQuestion } from "../shared/ask.ts";
import { infoMissingAction } from "../call/infoMissing.ts";
import { availableRoutes } from "../call/discovery.ts";
import { runCall } from "../call/runner.ts";
import type { EngineEnv } from "../shared/env.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";
import type { CallOutcome, StepFailureCause, StepOutcome } from "../shared/outcomes.ts";
import { checkStepLimits, repeatsApprovedCall } from "../shared/limits.ts";
import { failureCauseOf, nextAttempt, routeExhausted } from "../../recovery.ts";
import type { Attempt } from "../../recovery.ts";
import { BUDGET } from "../../budget.ts";
import type { ExecutableRoute } from "../../types/routes.ts";
import { writeNoteFact } from "./mailbox.ts";

/** El nombre del agente externo en el pedido: «Claude Code», «claude-code», «claudecode». */
const AGENT_NAME = /\bclaude[\s-]?code\b/i;

/** Preguntas que la tarea ya le hizo al usuario y que tienen tope por tarea (las cuenta `runTask`, que las comparte entre pasos). */
export interface TaskQuestions {
  stuck: number;
  rejection: number;
}

const CANCELLED: StepOutcome = { kind: "cancelled" };

/** Ejecuta un paso para el ítem `itemId` del plan (`null`: paso sin plan, solo en pruebas) hasta que termina `completed` o `failed`. */
export async function runStep(env: EngineEnv, instruction: string, itemId: string | null = null, questions: TaskQuestions = { stuck: 0, rejection: 0 }): Promise<StepOutcome> {
  const { ctx, runtime } = env;
  if (runtime.cancelled || ctx.isClosed()) return CANCELLED;

  // ── Abrir el paso.
  const stepId = ctx.apply({ op: "add", target: "steps", value: { instruction, itemId } }).ids[0];
  for (const note of runtime.takeUnwrittenNotes()) writeNoteFact(ctx, note, stepId);

  const finishStep = (state: "completed" | "failed"): void => {
    ctx.apply({ op: "update", target: stepId, value: { state } });
  };
  const failStep = (cause: StepFailureCause): StepOutcome => {
    finishStep("failed");
    return { kind: "failed", cause };
  };

  /** Pregunta al usuario, espera y deja el hecho escrito; `null` si el bucle puede seguir. `literalQuestion`: pregunta ya armada (un proceso que espera entrada). */
  const ask = async (literalQuestion?: string, keySuffix?: string, pid?: string): Promise<StepOutcome | null> => {
    const asked = await askUser(env, stepId, literalQuestion, keySuffix, pid);
    if (asked.kind === "answered") return null;
    return asked.kind === "cancelled" ? CANCELLED : { kind: "close", stopReason: asked.stopReason };
  };

  /** La pregunta de atasco (armada por código, sin modelo): cómo seguir con este paso. */
  const askHowToContinue = async (): Promise<StepOutcome | null> => {
    const asked = await askStuck(env, stepId);
    if (asked.kind === "answered") return null;
    return asked.kind === "cancelled" ? CANCELLED : { kind: "close", stopReason: asked.stopReason };
  };

  for (; ;) {
    if (runtime.cancelled || ctx.isClosed()) return CANCELLED;
    // El único punto de control de los topes del paso (`limits.ts`). Un atasco por llamadas pregunta al usuario antes de fallar (si no se le
    // preguntó ya en este paso); el paso falla igual y la respuesta queda a la vista de lo que siga (el siguiente paso).
    const hit = checkStepLimits(ctx, stepId);
    if (hit !== null) {
      if (!hit.askFirst || !canAskUser(ctx, stepId)) return failStep(hit.cause);
      const stop = await ask();
      return stop ?? failStep(hit.cause);
    }

    // ── Desde dónde retomar (escalera de recuperación): el primer intento y R3 consultan a Decisión 1; R0 a R2 dejan la ruta fija.
    const next = nextAttempt(ctx, stepId);
    if (next.kind === "exhausted") return failStep(next.cause);
    let attempt: Attempt = next;

    let outcome: CallOutcome | null = null;
    while (outcome === null) {
      let route: ExecutableRoute;
      if (attempt.route === null) {
        const chosen = await chooseRoute(attempt.excludeRoutes);
        if (chosen.kind !== "route") return chosen.kind === "none" ? failStep(chosen.cause) : chosen.outcome;
        route = chosen.route;
      } else route = attempt.route as ExecutableRoute;

      // ── La llamada.
      const called = await runCall(env, { stepId, route, tool: attempt.tool, excludeTools: attempt.excludeTools });
      if (called.kind === "no_tools" && attempt.route !== null) {
        // La ruta fija se quedó sin herramientas que ofrecer: el reintento sube a cambiar de ruta.
        attempt = routeExhausted(attempt);
        continue;
      }
      outcome = called;
    }

    switch (outcome.kind) {
      case "cancelled":
        return CANCELLED;
      case "close":
        return { kind: "close", stopReason: outcome.stopReason };
      case "no_tools":
        // Sin herramientas tras las exclusiones de la escalera: el paso falla por lo que lo trajo hasta acá (la última llamada), no por falta de herramientas.
        return failStep(attempt.excludeRoutes.length > 0 || attempt.excludeTools.length > 0 ? lastFailureCause() : "no_tools");
      case "registered":
        break;
    }

    // ── Qué sigue tras una llamada registrada: aprobada cierra el paso; `info_missing` pregunta al usuario (si todavía se puede); el resto, incluidas
    // las denegaciones (Guard o lista negra: `tool_rejected`; servidor: `denied`), vuelve a Decisión 1 con el motivo a la vista. Los topes (también
    // `maxDeniedPerStep`) se revisan al inicio de la vuelta.
    if (outcome.verdict === "approved") {
      finishStep("completed");
      return { kind: "completed" };
    }
    if (outcome.status === "loop_blocked") {
      // Pedir otra vez lo que ya salió bien es haberlo terminado; pedir otra vez lo que falló, dos veces, es un atasco.
      if (repeatsApprovedCall(ctx, outcome.callId)) {
        finishStep("completed");
        return { kind: "completed" };
      }
    }
    if (outcome.status === "info_missing" && canAskUser(ctx, stepId)) {
      // Pregunta enseguida solo si se sabe qué parámetro falta; la duda de la revisión reintenta primero y, si insiste, pregunta cómo seguir (`engine/call/infoMissing.ts`).
      const action = infoMissingAction(ctx, stepId, outcome.callId);
      if (action !== "retry") {
        const stop = action === "ask_param" ? await ask() : await askHowToContinue();
        if (stop !== null) return stop;
      }
    }
    // Un proceso que sigue vivo y espera una respuesta: no hay resultado que verificar, se le pregunta al usuario lo que el proceso pide y la respuesta
    // vuelve en la siguiente llamada. Con su propio tope (`maxProcessPromptsPerStep`): un prompt más allá de él lo acaba el tope de llamadas.
    if (outcome.status === "waiting_input" && outcome.prompt !== undefined && outcome.pid !== undefined && canAskProcessPrompt(ctx, stepId)) {
      const stop = await ask(processQuestion(outcome.prompt), processAnswerSuffix(outcome.pid), outcome.pid);
      if (stop !== null) return stop;
    }
    // El usuario rechazó la operación: se le pregunta ENSEGUIDA qué cambiar, con la operación a la vista (sin la pregunta el modelo repetiría lo mismo). La respuesta
    // entra como dato y el reintento rehace los argumentos (R1). Con tope por tarea; agotado, la escalera sigue sola.
    if (outcome.status === "user_rejected" && questions.rejection < BUDGET.maxRejectionQuestionsPerTask) {
      questions.rejection++;
      const asked = await askRejected(env, stepId, outcome.callId);
      if (asked.kind === "cancelled") return CANCELLED;
      if (asked.kind === "close") return { kind: "close", stopReason: asked.stopReason };
    }
    // El escalón del próximo intento y los topes de protección se revisan al volver al inicio.
  }

  /** Decisión 1 entre las rutas usables menos las excluidas por la escalera. Sin ninguna, el paso falla. */
  async function chooseRoute(
    exclude: readonly string[],
  ): Promise<{ kind: "route"; route: ExecutableRoute } | { kind: "none"; cause: StepFailureCause } | { kind: "stop"; outcome: StepOutcome }> {
    const routes = (await availableRoutes(env, EXECUTABLE_ROUTES)).filter((r) => !exclude.includes(r));
    if (runtime.cancelled || ctx.isClosed()) return { kind: "stop", outcome: CANCELLED };
    if (routes.length === 0) return { kind: "none", cause: exclude.length > 0 ? lastFailureCause() : "no_tools" };
    // El usuario nombró al agente (doc de rediseño 03 §4): la ruta la fija el código, sin D1. Cuenta el paso, o el pedido si el plan tiene un solo ítem.
    if (routes.includes("agents") && namesAgent()) return { kind: "route", route: "agents" };
    const input = routeInput(ctx.view.forRoute(routeViewOptions()), { routes });
    const query = await queryModel(() => env.decision.chooseRoute(input, runtime.signal), pauseOf(env, "decision"));
    if (!query.ok) {
      const closure = closeOnFailure(env, stepId, query.failure, query.error);
      return { kind: "stop", outcome: closure.kind === "cancelled" ? CANCELLED : { kind: "close", stopReason: closure.stopReason } };
    }
    if (runtime.cancelled || ctx.isClosed()) return { kind: "stop", outcome: CANCELLED };
    return { kind: "route", route: query.value.route };
  }

  /** ¿El paso (o el pedido, con un plan de un ítem) nombra a Claude Code? */
  function namesAgent(): boolean {
    const step = ctx.find("steps", {}).find((st) => st.id === stepId);
    if (step !== undefined && AGENT_NAME.test(step.instruction)) return true;
    return ctx.find("plan", {}).length <= 1 && AGENT_NAME.test(ctx.task.request);
  }

  /** La causa del fallo cuando ya no quedan rutas por probar: la de la última llamada del paso. */
  function lastFailureCause(): StepFailureCause {
    const last = ctx.find("calls", { stepId }).at(-1);
    return last === undefined ? "no_tools" : failureCauseOf(last);
  }
}