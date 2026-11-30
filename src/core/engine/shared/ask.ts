/**
 * JARVIS Core — Pregunta al usuario (`ask_user`).
 *
 * Cuando la revisión de argumentos da `info_missing` o el paso llegaría al tope de llamadas, `runStep` llama a `askUser`:
 *
 * 1. Se genera el texto de la pregunta con el LLM a partir de `forAsk` (`generateQuestion`). Una salida inválida ya se
 *    reintentó una vez dentro de Qwen; si persiste, o el servicio cae, `service_unavailable`. Sin texto de reserva.
 * 2. Se espera la respuesta en el `TaskRuntime` (la espera no vive en el contexto, 5.3). La cancelación resuelve la espera.
 * 3. Se escribe el hecho `answer_<stepId>_<n>` = `pregunta -> respuesta` (n = número de la pregunta en el paso; la de un proceso lleva además `_p<pid>`), recortado
 *    al tope de un hecho con `clipWithin`. Si se recortó, el texto completo va al almacén y a `refs` en el mismo
 *    `apply`. Un fallo del almacén conserva el hecho recortado, registra `service_unavailable` y cierra la tarea.
 *
 * Un proceso que espera entrada (`waiting_input`) usa el mismo mecanismo con la pregunta ya armada por el código (`processQuestion`): el usuario ve
 * exactamente lo que el proceso pide, sin paráfrasis ni una llamada al modelo.
 *
 * Pregunta de atasco (`askStuck`): cuando un paso se atasca (`repeat_blocked` o `call_cap`, `isStall`) porque falta un dato que solo el usuario tiene (la última llamada del paso que no fue
 * una repetición bloqueada quedó `info_missing`, `stalledOnMissingInfo`) y el usuario no intervino desde su última llamada, `runTask` pausa la tarea y le pregunta cómo seguir, con un texto armado por el código (sin modelo). La respuesta es un hecho `answer_*` más: la lista de pendientes la recibe como entrada del usuario
 * y el anti-bucle la cuenta como algo nuevo en la tarea. Tope: `BUDGET.maxStuckQuestionsPerTask`.
 *
 * Pregunta tras un rechazo (`askRejected`): cuando un paso falla por `user_rejected` (`failureQuestion` decide cuál de las dos preguntas corresponde), `runTask` pausa la tarea y le pregunta qué cambiar: el diálogo de
 * aprobación no trae motivo y, sin la pregunta, el modelo repite la misma operación. Mismo mecanismo y origen `engine`. Tope: `BUDGET.maxRejectionQuestionsPerTask`.
 *
 * No se registra ninguna llamada. Topes por paso: `BUDGET.maxQuestionsPerStep` para las preguntas del modelo (`canAskUser`) y
 * `BUDGET.maxProcessPromptsPerStep` para las de procesos (`canAskProcessPrompt`); se distinguen por la clave del hecho (`answer_<paso>_<n>_p<pid>`).
 */

import { BUDGET } from "../../budget.ts";
import { clipAtWord, flatten } from "../../text.ts";
import { isExecuted } from "../../ctx/index.ts";
import type { Call, Op, TaskContext } from "../../ctx/index.ts";
import type { QuestionSource } from "../../types/waiting.ts";
import { RefVaultError } from "../../refs/refVault.ts";
import { renderAsk } from "../../render/index.ts";
import { askRenderOptions } from "./decisionInputs.ts";
import { clipWithin, withLineCount } from "./args.ts";
import type { EngineEnv } from "./env.ts";
import { closeOnFailure, pauseOf, queryModel } from "./failures.ts";
import { countStep, isStall } from "./limits.ts";
import type { StepFailureCause } from "./outcomes.ts";

type AskOutcome =
  | { readonly kind: "answered" }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

const UNRECOVERABLE: AskOutcome = { kind: "close", stopReason: "unrecoverable" };

/** Tope de caracteres del prompt del proceso dentro de la pregunta. */
const PROMPT_MAX = 200;

/** Cierre fijo de la pregunta de un proceso; en el hecho `answer_*` lo sigue ` -> <respuesta>`. */
const PROCESS_ANSWER_SEPARATOR = "¿Qué debo responder? -> ";

/** La pregunta al usuario cuando un proceso espera entrada: el prompt detectado, en una línea y recortado. */
export function processQuestion(prompt: string): string {
  return `El proceso está esperando una entrada: "${clipAtWord(flatten(prompt), PROMPT_MAX)}". ¿Qué debo responder?`;
}

/**
 * Sufijo de la clave del hecho de la respuesta a un proceso (`answer_<paso>_<n>_p<pid>`): ata la respuesta al proceso que preguntó sin cambiar lo que leen
 * los modelos (las vistas muestran el texto de la respuesta, nunca la clave). Medido: poner el `pid` en el texto de la pregunta bajaba la verificación.
 */
export const processAnswerSuffix = (pid: string): string => `p${pid}`;
const PROCESS_ANSWER_KEY = /_p(\d+)$/;

/** El proceso al que respondió un hecho `answer_*`, por su clave; `null` si fue la respuesta a otra pregunta. */
export function processOfAnswerKey(key: string): string | null {
  return PROCESS_ANSWER_KEY.exec(key)?.[1] ?? null;
}

/**
 * La respuesta del usuario dentro del valor de un hecho `answer_*` de un proceso (`pregunta -> respuesta`), o `null` si el hecho pudo recortarse y la
 * respuesta ya no es segura. Es lo que sigue a la ÚLTIMA aparición del cierre: el prompt lo escribió el proceso y podría imitarlo; la respuesta va al final.
 */
export function processAnswerText(value: string): string | null {
  if (value.length >= BUDGET.factValueMax) return null;
  const at = value.lastIndexOf(PROCESS_ANSWER_SEPARATOR);
  return at < 0 ? null : value.slice(at + PROCESS_ANSWER_SEPARATOR.length);
}

/**
 * `literalQuestion`: texto ya armado por el código; sin él, el LLM redacta la pregunta a partir de `forAsk`. `keySuffix`: se agrega a la clave del hecho de la
 * respuesta (`answer_<paso>_<n>_<sufijo>`), para quien necesite saber después a qué respondió (`processAnswerSuffix`).
 */
export async function askUser(env: EngineEnv, stepId: string, literalQuestion?: string, keySuffix?: string, pid?: string): Promise<AskOutcome> {
  const { ctx, runtime } = env;

  let question: string;
  if (literalQuestion !== undefined) {
    question = literalQuestion;
  } else {
    // `forAsk` no muestra efectos: no desborda.
    const view = renderAsk(ctx.view.forAsk(), askRenderOptions());

    // El LLM ya reintentó una vez una salida inválida (Qwen): aquí no se repite.
    const generated = await queryModel(() => env.llm.generateQuestion({ view }, runtime.signal), pauseOf(env, "llm"));
    if (!generated.ok) {
      const closure = closeOnFailure(env, stepId, generated.failure, generated.error);
      return closure.kind === "cancelled" ? { kind: "cancelled" } : UNRECOVERABLE;
    }
    if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
    question = generated.value.question;
  }
  return awaitAnswer(env, stepId, question, literalQuestion !== undefined || pid !== undefined ? "process" : "model", keySuffix, pid);
}

/** Muestra la pregunta, espera la respuesta y deja el hecho `answer_*` escrito (recortado si hace falta). */
async function awaitAnswer(env: EngineEnv, stepId: string, question: string, source: QuestionSource, keySuffix?: string, pid?: string): Promise<AskOutcome> {
  const { ctx, runtime, deps } = env;
  const outcome = await runtime.askUser({
    stepId,
    question,
    source,
    ...(pid !== undefined ? { pid } : {}),
  });
  if (outcome.kind === "cancelled" || runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };

  const full = `${question} -> ${outcome.answer}`;
  const value = clipWithin(full, BUDGET.factValueMax);
  const key = keySuffix === undefined ? ctx.nextAnswerKey(stepId) : `${ctx.nextAnswerKey(stepId)}_${keySuffix}`;
  const setFact: Op = { op: "set", target: `facts.${key}`, value: { value, stepId } };

  if (value === full) {
    ctx.apply(setFact);
    return { kind: "answered" };
  }

  // Recortado: el texto completo va a disco y a `refs`; si el almacén falla se conserva el hecho recortado.
  try {
    const stored = await deps.vault.put(ctx.task.id, full);
    if (ctx.isClosed()) return { kind: "cancelled" };
    ctx.apply([
      { op: "add", target: "refs", value: { stepId, label: withLineCount(key, full), size: stored.size, where: stored.where } },
      setFact,
    ]);
    return { kind: "answered" };
  } catch (error) {
    if (!(error instanceof RefVaultError)) throw error;
    console.error(`[Engine] no se pudo guardar la respuesta completa del usuario: ${error.message}`);
    if (ctx.isClosed()) return { kind: "cancelled" };
    ctx.apply([setFact, { op: "add", target: "errors", value: { stepId, kind: "service_unavailable" } }]);
    return UNRECOVERABLE;
  }
}
// ───────────────────────── Pregunta de atasco ─────────────────────────

/** Tope de caracteres del último motivo dentro de la pregunta de atasco. */
const STUCK_REASON_MAX = 160;

/**
 * El texto de la pregunta de atasco: qué se intentaba, cuántos intentos hubo y el último motivo conocido (el de la última llamada del paso con resumen; una
 * `loop_blocked` no lo tiene). Lo arma el código, sin modelo: el usuario ve lo que pasó, no una paráfrasis.
 */
export function stuckQuestion(instruction: string, calls: readonly Call[]): string {
  const attempts = countStep(calls).attempts;
  const last = [...calls].reverse().find((c) => c.summary !== null && c.summary.trim() !== "");
  const reason = last?.summary == null ? "" : ` Último motivo (${last.tool}): "${clipAtWord(flatten(last.summary), STUCK_REASON_MAX)}".`;
  return `No pude avanzar con «${clipAtWord(flatten(instruction), STUCK_REASON_MAX)}» tras ${attempts} intentos.${reason} ¿Cómo seguimos? Podés darme lo que falta o indicarme otra forma de hacerlo; si preferís dejarlo, cancelá la tarea.`;
}

/**
 * ¿El paso se atascó por un dato que falta? La última llamada del paso que no fue una repetición bloqueada (`loop_blocked`) quedó `info_missing`: lo que falta no lo resuelve otro
 * intento ni otra reescritura del ítem. Los demás atascos (una lectura rechazada que se repite, errores pasajeros de una herramienta) tienen información para reescribir el ítem y siguen
 * la recuperación de siempre.
 */
export function stalledOnMissingInfo(ctx: TaskContext, stepId: string): boolean {
  const last = ctx.find("calls", { stepId }).filter((c) => c.status !== "loop_blocked").at(-1);
  return last?.status === "info_missing";
}

/**
 * ¿El usuario ya intervino en el paso desde su última llamada? Si respondió después de la última llamada (p. ej. la pregunta que se hace antes de fallar por tope
 * de llamadas), preguntarle de nuevo sería repetirle lo que acaba de contestar.
 */
export function answeredSinceLastCall(ctx: TaskContext, stepId: string): boolean {
  const lastCallAt = Math.max(Number.NEGATIVE_INFINITY, ...ctx.find("calls", { stepId }).map((c) => c.at));
  return ctx.answers(stepId).some((a) => a.at > lastCallAt);
}

/**
 * Pausa la tarea y le pregunta al usuario cómo seguir tras un paso que se atascó (`isStall`). Mismo mecanismo que `askUser` (espera en el `TaskRuntime`, hecho `answer_*`),
 * con la pregunta armada por el código y el origen `engine`.
 */
export async function askStuck(env: EngineEnv, stepId: string): Promise<AskOutcome> {
  const { ctx } = env;
  const instruction = ctx.find("steps", { id: stepId })[0]?.instruction ?? "";
  return awaitAnswer(env, stepId, stuckQuestion(instruction, ctx.find("calls", { stepId })), "engine");
}

// ───────────────────────── Pregunta tras un rechazo del usuario ─────────────────────────

/** Argumentos que nombran sobre qué actúa una llamada, en orden: el destino de lo que escribe y, si no hay, el comando. */
const OPERATION_ARGS = ["path", "destination", "command", "source", "url"] as const;

/** Tope de caracteres de la operación y de la instrucción dentro de la pregunta. */
const REJECTED_OPERATION_MAX = 160;

/** Cómo se nombra la operación que el usuario rechazó: la herramienta y sobre qué (ruta o comando), recortado. */
function operationLabel(call: Call): string {
  const target = OPERATION_ARGS.map((key) => call.args?.[key]).find((v): v is string => typeof v === "string" && v.trim() !== "");
  return target === undefined ? call.tool : `${call.tool} sobre «${clipAtWord(flatten(target), REJECTED_OPERATION_MAX)}»`;
}

/**
 * El texto de la pregunta tras un rechazo: qué operación rechazó, para qué paso, y que el sistema no sabe qué quería distinto. Lo arma el código, sin modelo: el diálogo de aprobación
 * no pide motivo, así que ni el modelo ni el código saben qué cambiar, y repetir la misma operación solo vuelve a chocar con el rechazo.
 */
export function rejectionQuestion(instruction: string, rejected: Call): string {
  return `Rechazaste ${operationLabel(rejected)} (paso: «${clipAtWord(flatten(instruction), REJECTED_OPERATION_MAX)}»). No sé qué querías distinto. ¿Qué hago? Podés indicarme otra ruta, otro contenido u otra forma de hacerlo; si preferís dejarlo, cancelá la tarea.`;
}

/** La primera llamada que el usuario rechazó en el paso (la de su decisión: las siguientes pueden ser el eco automático de «ya rechazaste esto»); `undefined` si no hubo. */
export function firstUserRejection(ctx: TaskContext, stepId: string): Call | undefined {
  return ctx.find("calls", { stepId }).find((c) => c.status === "user_rejected");
}

/** Pausa la tarea y le pregunta al usuario qué cambiar tras rechazar una operación. Mismo mecanismo que `askStuck`, con la pregunta de `rejectionQuestion`. */
export async function askRejected(env: EngineEnv, stepId: string): Promise<AskOutcome> {
  const { ctx } = env;
  const rejected = firstUserRejection(ctx, stepId);
  if (rejected === undefined) return { kind: "answered" };
  const instruction = ctx.find("steps", { id: stepId })[0]?.instruction ?? "";
  return awaitAnswer(env, stepId, rejectionQuestion(instruction, rejected), "engine");
}

// ───────────────────────── Qué preguntar tras un paso fallido ─────────────────────────

/** Qué pregunta le corresponde al usuario tras un paso fallido: `stuck` (falta un dato), `rejected` (rechazó la operación) o ninguna. */
type FailureQuestion = "stuck" | "rejected";

export function failureQuestion(ctx: TaskContext, stepId: string, cause: StepFailureCause): FailureQuestion | null {
  if (isStall(cause) && stalledOnMissingInfo(ctx, stepId)) return "stuck";
  if (cause === "user_rejected" && firstUserRejection(ctx, stepId) !== undefined) return "rejected";
  return null;
}

// ───────────────────────── Topes de preguntas por paso ─────────────────────────

/** Las respuestas del usuario en el paso a preguntas de procesos: el proceso (de la clave del hecho) y el valor. */
function processAnswers(ctx: TaskContext, stepId: string): { readonly pid: string; readonly value: string | null }[] {
  const out: { pid: string; value: string | null }[] = [];
  for (const answer of ctx.answers(stepId)) {
    const pid = processOfAnswerKey(answer.key);
    if (pid !== null) out.push({ pid, value: answer.value });
  }
  return out;
}

/** Preguntas de procesos (`waiting_input`) ya hechas en el paso. */
function processPromptsAsked(ctx: TaskContext, stepId: string): number {
  return processAnswers(ctx, stepId).length;
}

/**
 * ¿Se puede preguntar al usuario en este paso? Preguntas del modelo (`info_missing`, antes de agotar el paso): `BUDGET.maxQuestionsPerStep`. Las de
 * procesos tienen su propio tope (`canAskProcessPrompt`) y no gastan este.
 */
export function canAskUser(ctx: TaskContext, stepId: string): boolean {
  return ctx.questionsAsked(stepId) - processPromptsAsked(ctx, stepId) < BUDGET.maxQuestionsPerStep;
}

/** ¿Se le puede preguntar al usuario lo que pide un proceso? Hasta `BUDGET.maxProcessPromptsPerStep` por paso (un instalador que pregunta dos veces). */
export function canAskProcessPrompt(ctx: TaskContext, stepId: string): boolean {
  return processPromptsAsked(ctx, stepId) < BUDGET.maxProcessPromptsPerStep;
}

/**
 * ¿El `input` de esta continuación es exactamente lo que el usuario respondió a la pregunta de ESE proceso en este paso, y esa respuesta todavía no se
 * envió? Entonces el texto lo escribió el usuario para ese proceso: pedirle además que apruebe el envío es preguntarle dos veces lo mismo. Cada
 * respuesta autoriza un envío: un segundo envío del mismo texto, sin una respuesta nueva, se confirma como cualquier escritura. `recordedInput` es el
 * `input` tal como queda registrado (recortado), para contar los envíos ya hechos.
 */
export function inputAnswersProcess(ctx: TaskContext, stepId: string, tool: string, args: Readonly<Record<string, unknown>>, recordedInput: unknown): boolean {
  if (typeof args.pid !== "number" || typeof args.input !== "string" || args.command !== undefined) return false;
  const pid = String(args.pid);
  const input = args.input;
  const answered = processAnswers(ctx, stepId).filter((a) => a.pid === pid && a.value !== null && processAnswerText(a.value) === input).length;
  if (answered === 0) return false;
  const sent = ctx
    .find("calls", { stepId, tool })
    .filter((c) => isExecuted(c) && c.args !== null && String(c.args.pid) === pid && c.args.input === recordedInput && c.args.command === undefined).length;
  return sent < answered;
}
