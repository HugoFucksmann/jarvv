/**
 * Derivaciones («se deriva, no se guarda»): funciones puras de solo lectura sobre los datos del contexto.
 * Nada se guarda: cada llamada recalcula desde `calls`, `steps` y `facts`. Reutilizan `closure.ts`
 * (`isEffect`, `canFinish`, `hasApprovedCall`).
 *
 * El contexto no conoce herramientas: `isRepeat` recibe la política de repetición ya resuelta.
 */

import { isEffect } from "./closure.ts";
import { violation } from "./errors.ts";
import { EXECUTED_CALL_STATUSES } from "./types.ts";
import type { Call, CallStatus, ContextData, Fact, Step } from "./types.ts";

// ───────────────────────── Predicados de llamada ─────────────────────────

/** Estados de una escritura que pudo dejar cambios parciales (5.4, posibles efectos). */
const POSSIBLE_EFFECT_STATUSES: readonly CallStatus[] = ["tool_error", "exception", "interrupted", "waiting_input"];

/** Fallo transitorio: la herramienta pudo fallar por algo pasajero, o la ejecución no terminó. */
export function isTransientFailure(call: Call): boolean {
  return POSSIBLE_EFFECT_STATUSES.includes(call.status);
}

/** Posible efecto: `write` con `tool_error`, `exception` o `interrupted`; pudo dejar cambios parciales. */
export function isPossibleEffect(call: Call): boolean {
  return call.kind === "write" && POSSIBLE_EFFECT_STATUSES.includes(call.status);
}

/**
 * Ejecutada: llegó a despacharse a la herramienta. Un `denied` cuenta como ejecutada: es siempre del servidor de la herramienta (lo que
 * deniega el Guard queda `tool_rejected`, no ejecutada).
 */
export function isExecuted(call: Call): boolean {
  return call.status === "denied" || (EXECUTED_CALL_STATUSES as readonly string[]).includes(call.status);
}

/**
 * Rechazada por `info_missing` (pre-chequeo o revisión D3: a los argumentos les falta un dato que la tarea no tiene), con huella de argumentos. Ese veredicto es función de los
 * argumentos y de lo que la tarea sabe (código determinista y decisión con temperatura 0): con los mismos argumentos y sin nada nuevo, vuelve a salir igual. Es el único rechazo previo
 * al despacho sin un tope propio: `args_invalid` lo hace subir en la escalera de recuperación, `tool_rejected` y `denied` tienen `maxDeniedPerStep`, `user_rejected` tiene `maxUserRejectionsPerStep`.
 */
function isInfoMissing(call: Call): boolean {
  return call.status === "info_missing" && call.sig !== null;
}

/** Aprobada por la verificación (5.4, hechas). */
export function isApproved(call: Call): boolean {
  return call.verdict === "approved";
}

/** Fallo de llamada: `status` distinto de `ok` (incluye `no_data` y `not_found`) o `verdict = rejected`. */
export function isFailure(call: Call): boolean {
  return call.status !== "ok" || call.verdict === "rejected";
}

/** Los últimos `size` elementos, en el mismo orden. */
export function lastN<T>(items: readonly T[], size: number): T[] {
  if (size <= 0) return [];
  return items.length <= size ? items.slice() : items.slice(items.length - size);
}

// ───────────────────────── Efectos, hechas e intentos ─────────────────────────

/** Efectos: sin tope. */
export function effectsOf(calls: readonly Call[]): Call[] {
  return calls.filter(isEffect);
}

/** Posibles efectos: se muestran aparte; no cuentan como efecto para el anti-loop ni el cierre. */
export function possibleEffectsOf(calls: readonly Call[]): Call[] {
  return calls.filter(isPossibleEffect);
}

/** Hechas (`done`): llamadas con `verdict = approved`, de cualquier `status`. */
export function doneCalls(calls: readonly Call[]): Call[] {
  return calls.filter(isApproved);
}

/**
 * Intentos (`attempts`): llamadas con `verdict` distinto de `approved` (fallos de cualquier `status`, rechazadas,
 * no ejecutadas y sin verificar). Con `stepId`, los del paso.
 */
export function attemptCalls(calls: readonly Call[], stepId?: string): Call[] {
  return calls.filter((c) => !isApproved(c) && (stepId === undefined || c.stepId === stepId));
}

/**
 * Intentos no aprobados desde la última llamada aprobada (el progreso): lo que falló DESPUÉS de lo último que salió bien. Los fallos de antes de ese progreso ya los
 * superó la tarea y no informan lo que sigue. Sin ninguna aprobada, todos.
 */
export function attemptsSinceProgress(calls: readonly Call[]): Call[] {
  let from = 0;
  for (let i = calls.length - 1; i >= 0; i--) {
    if (isApproved(calls[i])) {
      from = i + 1;
      break;
    }
  }
  return attemptCalls(calls.slice(from));
}

/** Fallos de llamada recientes; con `stepId`, los del paso. */
export function recentFailures(calls: readonly Call[], size: number, stepId?: string): Call[] {
  return lastN(
    calls.filter((c) => isFailure(c) && (stepId === undefined || c.stepId === stepId)),
    size,
  );
}

/** Últimas lecturas con datos: `kind = read`, `status = ok` y `verdict = approved`. */
export function lastReadsWithData(calls: readonly Call[], size: number): Call[] {
  return lastN(
    calls.filter((c) => c.kind === "read" && c.status === "ok" && isApproved(c)),
    size,
  );
}

/** Último resultado (`lastResult`): la última llamada aprobada que no es efecto; `null` si no hay. */
export function lastResultOf(calls: readonly Call[]): Call | null {
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    if (isApproved(c) && !isEffect(c)) return c;
  }
  return null;
}

/**
 * Resultado de un paso (`outcome`): la llamada aprobada del paso, solo si es una lectura (las escrituras ya se ven
 * como efectos). El recorte del `summary` lo hace la vista.
 */
export function outcomeOf(calls: readonly Call[], stepId: string): Call | null {
  for (const c of calls) {
    if (c.stepId === stepId && isApproved(c)) return c.kind === "read" ? c : null;
  }
  return null;
}

// ───────────────────────── Hechos: usuario y entorno ─────────────────────────

/** Prefijo de los hechos con la respuesta del usuario: `answer_<stepId>_<n>`. */
export const ANSWER_FACT_PREFIX = "answer_";

export function isAnswerKey(key: string): boolean {
  return key.startsWith(ANSWER_FACT_PREFIX);
}

/** Prefijo de los hechos con una nota del usuario llegada con la tarea en curso (buzón, doc de rediseño 05 §4): `note_<n>`. */
export const NOTE_FACT_PREFIX = "note_";

export function isNoteKey(key: string): boolean {
  return key.startsWith(NOTE_FACT_PREFIX);
}

/** Notas ya escritas en la tarea (la clave de la siguiente es `note_<n + 1>`). */
export function notesWritten(facts: { readonly [key: string]: Fact }): number {
  return Object.keys(facts).filter(isNoteKey).length;
}

/** Prefijo de los hechos con el hallazgo de un ítem `gather`: `finding_<itemId>` (doc de rediseño 01 §5). */
export const FINDING_FACT_PREFIX = "finding_";

export function isFindingKey(key: string): boolean {
  return key.startsWith(FINDING_FACT_PREFIX);
}

export const findingKeyOf = (itemId: string): string => `${FINDING_FACT_PREFIX}${itemId}`;

export interface FindingEntry {
  readonly itemId: string;
  readonly goal: string;
  readonly finding: string;
}

/** Los hallazgos vigentes, en el orden del plan: lo que se averiguó de cada ítem `gather`. */
export function findingsOf(data: Pick<ContextData, "plan" | "facts">): FindingEntry[] {
  const out: FindingEntry[] = [];
  for (const item of [...data.plan].sort((a, b) => a.order - b.order)) {
    const value = data.facts[findingKeyOf(item.id)]?.value;
    if (typeof value === "string" && value !== "") out.push({ itemId: item.id, goal: item.goal, finding: value });
  }
  return out;
}

/** Preguntas ya hechas en un paso: hechos `answer_*` de ese paso, incluidos los retirados (la clave sigue ocupada). */
export function questionsAsked(facts: { readonly [key: string]: Fact }, stepId: string): number {
  let count = 0;
  for (const key of Object.keys(facts)) {
    if (isAnswerKey(key) && facts[key].stepId === stepId) count++;
  }
  return count;
}

/** Una respuesta del usuario: la clave de su hecho y su valor (`null` si se retiró). */
export interface AnswerEntry {
  readonly key: string;
  readonly value: string | null;
  readonly at: number;
}

/** Las respuestas del usuario en un paso (hechos `answer_*` del paso, incluidos los retirados), en el orden en que se escribieron. */
export function answersOf(facts: { readonly [key: string]: Fact }, stepId: string): AnswerEntry[] {
  const out: AnswerEntry[] = [];
  for (const key of Object.keys(facts)) {
    if (isAnswerKey(key) && facts[key].stepId === stepId) out.push({ key, value: facts[key].value, at: facts[key].at });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Clave del hecho con la respuesta a la siguiente pregunta del paso: `answer_<stepId>_<n>`. */
export function nextAnswerKey(facts: { readonly [key: string]: Fact }, stepId: string): string {
  return `${ANSWER_FACT_PREFIX}${stepId}_${questionsAsked(facts, stepId) + 1}`;
}

export interface UserInputEntry {
  /** `answer`: respuesta a una pregunta (hecho `answer_*`). `rejection`: instrucción al rechazar una mutación. */
  readonly kind: "answer" | "rejection";
  readonly stepId: string;
  readonly text: string;
  readonly at: number;
}

/**
 * Entrada del usuario (`userInput`): hechos `answer_*` vigentes y `summary` de las llamadas `user_rejected` con
 * instrucción, en orden cronológico.
 */
export function userInputOf(data: Pick<ContextData, "calls" | "facts">): UserInputEntry[] {
  const out: UserInputEntry[] = [];
  for (const key of Object.keys(data.facts)) {
    const fact = data.facts[key];
    if (isAnswerKey(key) && fact.value !== null) out.push({ kind: "answer", stepId: fact.stepId, text: fact.value, at: fact.at });
    // Una nota del buzón es entrada del usuario como una respuesta: la ven los argumentos, la revisión y el pre-chequeo.
    if (isNoteKey(key) && fact.value !== null) out.push({ kind: "answer", stepId: fact.stepId, text: `User note: ${fact.value}`, at: fact.at });
  }
  for (const c of data.calls) {
    if (c.status === "user_rejected" && c.summary !== null) out.push({ kind: "rejection", stepId: c.stepId, text: c.summary, at: c.at });
  }
  return out.sort((a, b) => a.at - b.at);
}

export interface EnvEntry {
  readonly key: string;
  readonly value: string;
  readonly stepId: string;
  readonly at: number;
}

/** Hechos de entorno (`env`): hechos vigentes que no son `answer_*` (hoy, solo `process`). */
export function envOf(facts: { readonly [key: string]: Fact }): EnvEntry[] {
  const out: EnvEntry[] = [];
  for (const key of Object.keys(facts)) {
    const fact = facts[key];
    if (!isAnswerKey(key) && !isFindingKey(key) && !isNoteKey(key) && fact.value !== null) out.push({ key, value: fact.value, stepId: fact.stepId, at: fact.at });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ───────────────────────── Contadores ─────────────────────────

/** Escalaciones: pasos `failed`. */
export function escalationCount(steps: readonly Step[]): number {
  return steps.filter((s) => s.state === "failed").length;
}

/**
 * Pasos `failed` seguidos: los que van al final de la lista de pasos, sin ningún paso `completed` en el medio. Un paso que termina bien reinicia la cuenta: el
 * progreso no se paga con los fallos de antes. A diferencia de `escalationCount`, que cuenta todos los fallidos de la tarea.
 */
export function consecutiveFailedSteps(steps: readonly Step[]): number {
  let count = 0;
  for (let i = steps.length - 1; i >= 0; i--) {
    const state = steps[i].state;
    if (state === "completed") break;
    if (state === "failed") count++;
  }
  return count;
}

/**
 * Tamaño de las ventanas recientes: con 0, 1 y 2 o más escalaciones (`min(escalaciones, 2)`, en ambos modos)
 * las vistas muestran los últimos `windows[0]`, `windows[1]` y `windows[2]` elementos de cada lista. `windows` lo
 * pasa quien usa el contexto (`BUDGET.recentWindows`).
 */
export function recentWindowSize(steps: readonly Step[], windows: readonly number[]): number {
  if (windows.length === 0) violation("invalid_value", null, "`recentWindows` no puede estar vacío");
  const level = Math.min(escalationCount(steps), 2, windows.length - 1);
  return windows[level];
}

// ───────────────────────── Anti-loop ─────────────────────────

/**
 * Política de repetición de una herramienta (`repeat` del catálogo, resuelta por quien ejecuta):
 * - `strict` (por defecto): una lectura idéntica a una ya hecha se bloquea (ver `isRepeat` para las excepciones).
 * - `retry_failed`: además, tras un resultado fallido (`tool_error`, `no_data`, `not_found`...) se permite un reintento idéntico por paso.
 *   Para herramientas cuyo resultado puede cambiar entre dos llamadas iguales (la web).
 * - `rerun`: como `strict`, pero una ESCRITURA idéntica también se permite si hubo un efecto en el medio (algo cambió). Para lo que repetir no
 *   acumula y es justamente lo pedido tras un cambio: correr las pruebas o compilar otra vez. Quién la merece lo decide quien ejecuta
 *   (`policy/rerun.ts`, para los comandos de `run_command`).
 * - `allow`: nunca se bloquea (sondeos repetidos de una misma salida).
 */
export type RepeatPolicy = "strict" | "retry_failed" | "rerun" | "allow";

export interface RepeatOptions {
  readonly policy: RepeatPolicy;
  /** Paso desde el que se pide la llamada: un rechazo de la verificación vale solo dentro del paso que lo emitió. */
  readonly stepId: string;
}

/** Marca de tiempo del hecho `answer_*` más reciente (cualquier valor, incluido `null`); `-Infinity` si no hay. */
function latestAnswerAt(facts: { readonly [key: string]: Fact }): number {
  let latest = Number.NEGATIVE_INFINITY;
  for (const key of Object.keys(facts)) {
    if (isAnswerKey(key) && facts[key].at > latest) latest = facts[key].at;
  }
  return latest;
}

/**
 * Llamada repetida: ¿ejecutar `tool` con `sig` repite la llamada ejecutada idéntica más reciente?
 *
 * Se comparan herramienta y `sig` entre las llamadas ejecutadas de toda la tarea (un `denied` del servidor cuenta como ejecutada). Manda
 * la idéntica más reciente (`previous`) y su `kind`. `policy = allow` o `sig = null`: `false`, sin comparar.
 *
 * Primero, el orden (igual para cualquier política):
 * - Lectura idéntica: se bloquea salvo una escritura `ok` intermedia (cambió el mundo).
 * - Escritura idéntica: se bloquea salvo una lectura ejecutada intermedia; vale también si la anterior falló, porque pudo dejar cambios parciales.
 *   Con `rerun`, también la habilita un efecto intermedio (una escritura `ok` distinta), aunque la anterior se haya aprobado.
 * - Un hecho `answer_*` escrito después de la idéntica (`fact.at > previous.at`) cuenta como intermedio en ambos casos.
 *
 * Después, y solo para LECTURAS (una escritura que falló no se reintenta a ciegas), qué resultado previo permite repetir:
 * - `previous` aprobada por la verificación: se bloquea en toda la tarea (el dato ya se obtuvo y está a la vista).
 * - `previous` rechazada por la verificación (el resultado llegó pero no sirvió): vale **solo para su criterio**. Es un juicio contra la
 *   instrucción y lo esperado de ese paso; un paso con OTRO criterio puede aprobar lo que aquel rechazó. Dentro del mismo paso, o en otro paso
 *   que pide lo mismo (se reintenta un ítem con un paso nuevo), repetir da el mismo veredicto.
 * - `previous` fallida por algo pasajero (`tool_error`, `exception`, `interrupted`): se permite **un** reintento idéntico por paso. Con `retry_failed`,
 *   también tras `no_data` y `not_found`. En otro paso, siempre.
 * - `previous` `denied` (política del servidor): se bloquea.
 *
 * Una llamada `info_missing` (`isInfoMissing`: a los argumentos les falta un dato que la tarea no tiene) también cuenta como `previous`, para lecturas y escrituras y con cualquier política
 * salvo `allow`: su veredicto ya se conoce y repetirlo no puede cambiarlo. Se permite repetir solo si desde entonces entró algo nuevo a la tarea: una respuesta del usuario, un efecto o una
 * lectura ejecutada (lo leído es fuente del pre-chequeo). Los demás rechazos previos al despacho no entran acá: ya tienen su propio tope y su propia causa de fallo del paso.
 */
export function isRepeat(
  data: Pick<ContextData, "calls" | "facts" | "steps">,
  tool: string,
  sig: string | null,
  options: RepeatOptions,
): boolean {
  if (options.policy === "allow" || sig === null) return false;
  const calls = data.calls;
  let sawEffect = false;
  let sawRead = false;
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    if (c.tool === tool && c.sig === sig && isInfoMissing(c)) {
      if (latestAnswerAt(data.facts) > c.at) return false;
      return !sawEffect && !sawRead;
    }
    if (c.tool === tool && c.sig === sig && isExecuted(c)) {
      if (latestAnswerAt(data.facts) > c.at) return false;
      const blockedByOrder = c.kind === "read" ? !sawEffect : !sawRead && !(options.policy === "rerun" && sawEffect);
      if (!blockedByOrder) return false;
      return c.kind === "read" ? !mayRepeatRead(data.steps, calls, c, tool, sig, options) : true;
    }
    if (isEffect(c)) sawEffect = true;
    if (c.kind === "read" && isExecuted(c)) sawRead = true;
  }
  return false;
}

/** Dos pasos tienen el mismo criterio si piden lo mismo (la instrucción): reintentar un ítem con otro paso no cambia lo que se juzga. */
function sameCriterion(steps: readonly Step[], a: string, b: string): boolean {
  const first = steps.find((s) => s.id === a);
  const second = steps.find((s) => s.id === b);
  return first !== undefined && second !== undefined && first.instruction === second.instruction;
}

/** ¿Lo ocurrido con la lectura idéntica anterior (`previous`) permite repetirla? Ver `isRepeat`. */
function mayRepeatRead(steps: readonly Step[], calls: readonly Call[], previous: Call, tool: string, sig: string, options: RepeatOptions): boolean {
  if (previous.verdict === "approved" || previous.status === "denied") return false;
  const retriable = isTransientFailure(previous) || (options.policy === "retry_failed" && previous.status !== "ok");
  if (previous.stepId !== options.stepId) {
    // Otro paso: un resultado rechazado se juzgó contra el criterio de aquel; solo si el de este es otro puede salir distinto.
    const rejectedUnderAnotherCriterion = previous.status === "ok" && previous.verdict === "rejected" && !sameCriterion(steps, previous.stepId, options.stepId);
    return rejectedUnderAnotherCriterion || retriable;
  }
  if (!retriable) return false;
  // Un reintento por paso: si ya hay dos ejecuciones idénticas en este paso, el reintento ya se usó.
  const inStep = calls.filter((c) => c.stepId === options.stepId && c.tool === tool && c.sig === sig && isExecuted(c)).length;
  return inStep < 2;
}
