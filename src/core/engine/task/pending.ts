/**
 * JARVIS Core — Lista de pendientes.
 *
 * Una consulta aparte al LLM (sin thinking) devuelve la lista completa de lo que falta para cumplir la solicitud, a partir de la
 * solicitud, la lista anterior y lo hecho (`forPending`). `runTaskLoop` la hace al empezar, tras un paso fallido (reescribir el
 * ítem) y al vaciarse la lista (confirmar que no falta nada); entre tanto la lista la mantiene el código (`pendingList.ts`). El primer pendiente es la
 * instrucción del paso; la lista vacía significa que no queda nada por hacer. La lista vive solo en `runTaskLoop`: en el
 * contexto entra únicamente la instrucción del paso.
 *
 * Una lista vacía no siempre se acepta (`canFinish()` decide el cierre):
 * - Sin llamadas (primera vuelta) o solo con fallos: se consulta una vez más. Si vuelve vacía: sin llamadas se acepta
 *   (solicitud que no necesita herramientas, cierra `completed`); solo con fallos no se acepta y la instrucción es la
 *   solicitud entera.
 * - Con una llamada aprobada: se acepta y cierra `completed`. Con una `user_rejected` y ninguna aprobada: se acepta y cierra
 *   `no_alternatives`.
 *
 * Qwen ya repite una vez una salida inválida; si persiste, o el servicio cae, la tarea cierra `unrecoverable`. No hay paso
 * todavía: el fallo no registra `error`.
 */

import type { PreviousTask } from "../../contracts.ts";
import { pendingInput } from "../shared/decisionInputs.ts";
import type { EngineEnv } from "../shared/env.ts";
import { closeOnFailure, pauseOf, queryModel } from "../shared/failures.ts";

type PendingOutcome =
  /** `list` no vacía: `list[0]` es la instrucción del paso. */
  | { readonly kind: "next"; readonly list: readonly string[]; readonly tell: readonly string[] }
  /** Nada por hacer: la tarea cierra con `closure`. */
  | { readonly kind: "done"; readonly closure: "completed" | "no_alternatives"; readonly tell: readonly string[] }
  | { readonly kind: "close"; readonly stopReason: "unrecoverable" }
  | { readonly kind: "cancelled" };

type Listed = { readonly kind: "listed"; readonly list: readonly string[]; readonly tell: readonly string[] } | Extract<PendingOutcome, { kind: "close" | "cancelled" }>;

async function listPending(env: EngineEnv, input: ReturnType<typeof pendingInput>): Promise<Listed> {
  const { ctx, runtime } = env;
  const query = await queryModel(() => env.llm.generatePendingFromView(input, runtime.signal), pauseOf(env, "llm"));
  if (!query.ok) {
    const closure = closeOnFailure(env, null, query.failure, query.error);
    return closure.kind === "cancelled" ? { kind: "cancelled" } : { kind: "close", stopReason: closure.stopReason };
  }
  if (runtime.cancelled || ctx.isClosed()) return { kind: "cancelled" };
  return { kind: "listed", list: query.value.pending, tell: query.value.tell ?? [] };
}

/** La entrada de `pending` con la tarea anterior, si el pedido la continúa. */
const withThread = (input: ReturnType<typeof pendingInput>, thread: PreviousTask | null): ReturnType<typeof pendingInput> => (thread === null ? input : { ...input, thread });

interface PendingOptions {
  /** Cuántas veces seguidas la lista volvió idéntica al ítem fallido; el modelo recibe la misma entrada y solo cambia su temperatura. */
  readonly priorRewrites?: number;
  /** Lo que el usuario pidió cambiar de la lista que se le mostró para revisar (`listReview.ts`). */
  readonly feedback?: string;
  /** Con razonamiento breve: la lista que el usuario va a revisar (modo deliberative). */
  readonly thinking?: boolean;
  /** ¿D0 dijo que el pedido pide hacer algo (no es charla)? Sin D0 (no disponible, o una tarea retomada) no se sabe, y una lista vacía sin llamadas cierra como antes. */
  readonly actionable?: boolean;
}

export async function generatePending(env: EngineEnv, previous: readonly string[], options: PendingOptions = {}): Promise<PendingOutcome> {
  const { ctx } = env;
  const { priorRewrites = 0, feedback = null, thinking = false, actionable = false } = options;
  const base = withThread(pendingInput(ctx, previous, feedback), env.state.thread);
  const input = { ...base, ...(priorRewrites > 0 ? { priorRewrites } : {}), ...(thinking ? { thinking } : {}) };

  let listed = await listPending(env, input);
  if (listed.kind !== "listed") return listed;

  const closure = ctx.canFinish();
  const noCalls = ctx.find("calls", {}).length === 0;
  const premature = noCalls || closure === null;
  let tell = listed.tell;
  if (listed.list.length === 0 && premature) {
    listed = await listPending(env, input);
    if (listed.kind !== "listed") return listed;
    tell = [...tell, ...listed.tell];
  }

  if (listed.list.length > 0) return { kind: "next", list: listed.list, tell };
  // Sin ninguna llamada no hay nada que cerrar: D0 ya dijo que el pedido no es charla, así que una lista vacía es un fallo del generador y el plan es el
  // pedido literal. Antes la tarea cerraba `completed` sin hacer nada y la respuesta final salía de la charla (corrida real 2026-12-17: «¡Hola!» a «Leé…, sumá… y guardá…»).
  if (closure !== null && !(noCalls && actionable)) return { kind: "done", closure, tell };
  return { kind: "next", list: [ctx.task.request], tell };
}
