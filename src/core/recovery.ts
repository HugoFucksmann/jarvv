/**
 * JARVIS Core — Escalera de recuperación (doc de rediseño 02).
 *
 * Vive fuera del motor porque es una tabla pura sobre las llamadas del contexto: la usan el paso (`engine/task/stepLoop.ts`) y la traza (el escalón de cada intento).
 *
 * Cada llamada que no queda aprobada dice DESDE QUÉ ESCALÓN hay que retomar el paso, y el código retoma desde ahí: los modelos deciden el contenido dentro del escalón,
 * el código decide el alcance del cambio.
 *
 * | Escalón | Qué se rehace | Qué queda fijo |
 * |---|---|---|
 * | R0 · repetir | argumentos (fallo pasajero) | ruta y herramienta |
 * | R1 · argumentos | argumentos | ruta y herramienta |
 * | R2 · herramienta | herramienta y argumentos | ruta; la herramienta que falló sale de las opciones de D2 |
 * | R3 · ruta | ruta, herramienta y argumentos | la ruta que falló sale de las opciones de D1 |
 * | R4 · ítem | el paso falla y `runTask` reescribe el ítem (`replace`) | — |
 *
 * R5 (el usuario) no está en la línea: lo disparan `info_missing`, `user_rejected` y `waiting_input` en `runStep`, en el escalón que esté. R6 (abandonar el ítem) es de
 * `runTask` y del plan.
 *
 * Todo se deriva de las llamadas del paso, sin estado nuevo: `nextAttempt` vuelve a recorrerlas, decide el escalón de cada reintento con la tabla y gasta su presupuesto.
 * El primer intento del paso es «R3 sin exclusiones» y no gasta presupuesto. Las exclusiones son reales: no son una marca en el texto, la opción no se ofrece.
 *
 * R0 se diferencia de R1 solo en el presupuesto: los argumentos se vuelven a generar igual (repetir la huella idéntica la bloquearía el anti-bucle), así que un fallo
 * pasajero tiene un intento más en la misma herramienta antes de gastar los de R1.
 */

import type { Call, TaskContext } from "./ctx/index.ts";
import type { StepFailureCause } from "./types/stepFailure.ts";

/** Motivo fijo de un `args_invalid` de la revisión: el modelo de decisión solo elige la opción, no dice qué argumento falla. */
export const REVIEW_ARGS_INVALID_NOTE =
  "The review found a wrong argument: a value is invented, copied incorrectly, or contradicts the task or the data read. Write the arguments again from the task and the data.";

/**
 * La «firma» de un error de herramienta: su texto sin lo que cambia entre dos corridas del mismo error, en minúsculas y con los espacios colapsados. Dos errores con
 * la misma firma son el mismo error. Lo que no cuenta:
 * - el `pid` y la duración de una llamada de `run_command`;
 * - las líneas que PowerShell agrega con la posición y el texto del comando que falló (`En línea: 1 Carácter: 1`, `At line:1 char:1`, `+ Get-X -Online | Where-Object …`,
 *   `+ ~~~~`): cuando el modelo cambia el comando para reintentar, el error (por ejemplo «requiere elevación») es el mismo pero esas líneas no, y la guarda de «el
 *   mismo error dos veces» nunca disparaba.
 */
export function toolErrorSignature(summary: string | null): string {
  return (summary ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*\+(\s|$)/.test(line) && !/^\s*(en línea|at line)\s*:/i.test(line))
    .join("\n")
    .toLowerCase()
    .replace(/\bpid: ?\d+/g, "")
    .replace(/\bduration: ?[\d.]+ ?m?s\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}


const RUNGS = ["R0", "R1", "R2", "R3", "R4"] as const;
export type Rung = (typeof RUNGS)[number];

/** Presupuesto de cada escalón dentro del paso (doc 02 §3). Agotado, se sube uno. */
const RUNG_BUDGET: Readonly<Record<Exclude<Rung, "R4">, number>> = { R0: 1, R1: 2, R2: 2, R3: 1 };

/** Cómo reacciona el paso a una llamada que no quedó aprobada. */
interface Reaction {
  /** Escalón mínimo del reintento. */
  readonly min: Rung;
  /** Si al agotar el escalón mínimo hay que saltar directo al ítem (R4) en lugar de subir uno: `not_found` en una lectura no se arregla cambiando de herramienta. */
  readonly ceiling?: Rung;
  /**
   * El reintento no gasta presupuesto: lo que pasó no fue un fallo del modelo sino información nueva (el usuario respondió o rechazó, o un proceso vivo pide una
   * respuesta). Los acotan los topes de protección (`limits.ts`: preguntas, rechazos del usuario, ejecuciones e intentos), igual que antes de la escalera.
   */
  readonly free?: boolean;
}

const rank = (r: Rung): number => RUNGS.indexOf(r);

/** Cuántas llamadas del paso, hasta la actual inclusive, cumplen `match`: la 2.ª vez de un mismo fallo sube de escalón. */
const occurrences = (upTo: readonly Call[], match: (c: Call) => boolean): number => upTo.filter(match).length;

/** El resumen de un comando que dejó su proceso corriendo (`run_command`, `status: running · … · pid: N`). */
const RUNNING_PROCESS = /^status: running\b/;

const isToolFailure = (c: Call): boolean => c.status === "tool_error" || c.status === "exception" || (c.status === "not_found" && c.kind === "write");

/** Tabla A del doc 02 §3: el escalón mínimo del reintento tras la llamada `upTo.at(-1)`. */
export function reactionOf(upTo: readonly Call[], missing: ReadonlySet<string> = new Set()): Reaction {
  const c = upTo[upTo.length - 1];
  // Un error de la herramienta también queda con veredicto `rejected` (`no_usable_data`, sin consultar al modelo): se juzga por su estado, no por el veredicto.
  const failedInTool = isToolFailure(c) || c.status === "interrupted" || (c.status === "not_found" && c.kind === "read");
  // Un proceso que sigue corriendo todavía no dio su resultado: lo que sigue es hablarle a ESE proceso (misma herramienta). Cambiar de herramienta no sirve: agotado R1,
  // el ítem.
  if (c.status === "ok" && c.verdict === "rejected" && RUNNING_PROCESS.test(c.summary ?? "")) return { min: "R1", ceiling: "R1" };
  if (c.verdict === "rejected" && !failedInTool) {
    if (c.reason === "no_usable_data") return { min: "R2" };
    return { min: occurrences(upTo, (x) => x.verdict === "rejected" && x.reason !== "no_usable_data") >= 2 ? "R2" : "R1" };
  }
  switch (c.status) {
    case "exception":
    case "interrupted":
      return { min: occurrences(upTo, (x) => x.status === "exception" || x.status === "interrupted") >= 2 ? "R1" : "R0" };
    case "tool_error": {
      const previous = upTo.slice(0, -1).filter(isToolFailure).at(-1);
      return { min: previous !== undefined && toolErrorSignature(previous.summary) === toolErrorSignature(c.summary) ? "R2" : "R1" };
    }
    case "not_found":
      if (c.kind === "write") {
        const previous = upTo.slice(0, -1).filter(isToolFailure).at(-1);
        return { min: previous !== undefined && toolErrorSignature(previous.summary) === toolErrorSignature(c.summary) ? "R2" : "R1" };
      }
      return { min: "R1", ceiling: "R1" };
    case "no_data":
      return { min: "R2" };
    case "args_invalid":
      // La revisión (D3) no dice qué argumento falla: la 2.ª vez el problema es el ítem, no la llamada.
      if (c.summary === REVIEW_ARGS_INVALID_NOTE) return occurrences(upTo, (x) => x.status === "args_invalid" && x.summary === REVIEW_ARGS_INVALID_NOTE) >= 2 ? { min: "R4" } : { min: "R1" };
      return { min: "R1" };
    case "loop_blocked":
      // La misma lectura que ya dijo que la ruta no existe: repetirla o cambiar de herramienta no la hace aparecer; el ítem se reescribe (corrida real 2026-12-17:
      // `not_found`, dos `loop_blocked` y la escalera siguió con otras herramientas sobre la misma ruta).
      // `missing`: lo mismo en un paso anterior de la tarea (un ítem reescrito que vuelve a leer la ruta que no existe).
      if ((c.sig !== null && missing.has(c.sig)) || upTo.some((x) => x.status === "not_found" && x.kind === "read" && x.tool === c.tool && x.sig === c.sig)) return { min: "R4" };
      return { min: occurrences(upTo, (x) => x.status === "loop_blocked") >= 2 ? "R2" : "R1" };
    case "tool_rejected":
      return { min: occurrences(upTo, (x) => x.status === "tool_rejected") >= 2 ? "R2" : "R1" };
    case "denied":
      return { min: "R2" };
    // Con el usuario de por medio (la pregunta ya se hizo en `runStep`) o un proceso que espera una respuesta: entra información nueva y se rehacen los argumentos,
    // sin gastar el presupuesto de R1.
    case "info_missing":
    case "user_rejected":
    case "waiting_input":
      return { min: "R1", free: true };
    default:
      return { min: "R1" };
  }
}

/** Por qué falla el paso cuando la escalera llega al ítem: lo dice la última llamada. */
export function failureCauseOf(c: Call): StepFailureCause {
  if (isToolFailure(c)) return "tool_failed";
  if (c.verdict === "rejected") return "verify_rejected";
  switch (c.status) {
    case "args_invalid":
    case "info_missing":
      return "review_rejected";
    case "loop_blocked":
      return "repeat_blocked";
    case "tool_rejected":
    case "denied":
      return "denied";
    case "user_rejected":
      return "user_rejected";
    case "not_found":
    case "no_data":
      return "verify_rejected";
    default:
      return "call_cap";
  }
}

/** El próximo intento del paso: desde qué escalón, con qué fijo y qué excluido. */
export interface Attempt {
  readonly kind: "attempt";
  readonly rung: Rung;
  /** Ruta fija (R0, R1, R2): D1 no se consulta. */
  readonly route: string | null;
  /** Herramienta fija (R0, R1): D2 no se consulta. */
  readonly tool: string | null;
  /** Herramientas que ya fallaron en el paso de una forma que cambiar los argumentos no arregla: no se ofrecen a D2. */
  readonly excludeTools: readonly string[];
  /** Rutas que ya se dejaron: no se ofrecen a D1. */
  readonly excludeRoutes: readonly string[];
}

export interface StepExhausted {
  readonly kind: "exhausted";
  readonly cause: StepFailureCause;
  /** El escalón al que llegó: R4 (el ítem). */
  readonly rung: "R4";
}

/** El primer intento de un paso: R3 sin exclusiones (Decisión 1 elige entre todas las rutas). */
export const FIRST_ATTEMPT: Attempt = { kind: "attempt", rung: "R3", route: null, tool: null, excludeTools: [], excludeRoutes: [] };

/** El escalón que toca desde `min` con lo ya gastado; R4 si se agotó todo (o si `ceiling` corta antes). */
function climb(min: Rung, used: Readonly<Record<string, number>>, ceiling?: Rung): Rung {
  for (let i = rank(min); i < RUNGS.length; i++) {
    const rung = RUNGS[i];
    if (rung === "R4") return "R4";
    if (ceiling !== undefined && i > rank(ceiling)) return "R4";
    if ((used[rung] ?? 0) < RUNG_BUDGET[rung]) return rung;
  }
  return "R4";
}

/** Aplica el escalón `rung` tras la llamada `c`: qué queda fijo y qué se excluye. */
function attemptAfter(rung: Exclude<Rung, "R4">, c: Call, previous: Attempt): Attempt {
  switch (rung) {
    case "R0":
    case "R1":
      return { ...previous, rung, route: c.route, tool: c.tool };
    case "R2":
      return { ...previous, rung, route: c.route, tool: null, excludeTools: [...new Set([...previous.excludeTools, c.tool])] };
    case "R3":
      return { ...previous, rung, route: null, tool: null, excludeRoutes: [...new Set([...previous.excludeRoutes, c.route])] };
  }
}

/** Recorre las llamadas del paso y decide el escalón de cada reintento, gastando presupuestos. Puro: lo usan `nextAttempt` y la traza. */
export function ladderOf(calls: readonly Call[], missing: ReadonlySet<string> = new Set()): { readonly next: Attempt | StepExhausted; readonly rungs: readonly Rung[] } {
  const used: Record<string, number> = {};
  const rungs: Rung[] = [];
  let attempt: Attempt = FIRST_ATTEMPT;
  for (let i = 0; i < calls.length; i++) {
    const upTo = calls.slice(0, i + 1);
    const reaction = reactionOf(upTo, missing);
    const rung = reaction.free === true ? reaction.min : climb(reaction.min, used, reaction.ceiling);
    rungs.push(rung);
    if (rung === "R4") return { next: { kind: "exhausted", cause: failureCauseOf(calls[i]), rung: "R4" }, rungs };
    if (reaction.free !== true) used[rung] = (used[rung] ?? 0) + 1;
    attempt = attemptAfter(rung, calls[i], attempt);
  }
  return { next: attempt, rungs };
}

/** Desde dónde retoma el paso: el próximo intento, o el paso agotado (la escalera llegó al ítem). */
export function nextAttempt(ctx: TaskContext, stepId: string): Attempt | StepExhausted {
  // Las firmas de las lecturas de la tarea que dijeron que la ruta no existe.
  const missing = new Set(ctx.find("calls", {}).filter((c) => c.status === "not_found" && c.kind === "read" && c.sig !== null).map((c) => c.sig as string));
  return ladderOf(ctx.find("calls", { stepId }), missing).next;
}

/** Sube un intento a R3 cuando su ruta fija se quedó sin herramientas que ofrecer (todas excluidas o ninguna usable). */
export function routeExhausted(attempt: Attempt): Attempt {
  return { ...attempt, rung: "R3", route: null, tool: null, excludeRoutes: attempt.route === null ? attempt.excludeRoutes : [...new Set([...attempt.excludeRoutes, attempt.route])] };
}
