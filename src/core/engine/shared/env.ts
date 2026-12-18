/**
 * JARVIS Core — Entorno de ejecución de una tarea.
 *
 * Reúne lo que `runStep`, `runCall`, `verifyCall` y `askUser` comparten: el contexto, el `TaskRuntime`, las dependencias y
 * los clientes de los modelos ya envueltos con la captura de la traza. Se crea una vez por tarea: el envoltorio lee
 * `ctx.n`, que es de esa tarea.
 */

import type { TaskContext } from "../../ctx/index.ts";
import { captureDecision, captureLlm } from "./capture.ts";
import { NULL_SINK, type CaptureSink } from "../../trace/sink.ts";
import type { PreviousTask } from "../../contracts.ts";
import type { ContinuationInput, CoverageDecisionInput, DependencyDecisionInput, ItemKindDecisionInput, DeliverableUseInput, PlaceNamedInput, EngineDeps, EngineLLM, FirstQueryInput, IActionDecision, ReadSelectionInput } from "../../contracts.ts";
import type { MemoryProvider } from "../../../memory/index.ts";
import type { TaskRuntime } from "./runtime.ts";

/**
 * Lo vivo de la tarea que no es del contexto: lo que el motor recuerda mientras corre y no entra al log. El estado persistido (pasos, llamadas, hechos, `recalled`)
 * vive en `ctx` y pasa por `apply`. Se crea al empezar la tarea (`createEngineEnv`) y viaja en `env.state`; se mantiene chico: solo lo que varias fases leen o escriben.
 * Lo que usa una sola función (el plan de la tarea) es local de esa función (`plan.ts`, sobre la sección `plan` del contexto).
 */
interface TaskExecutionState {
  /** La tarea anterior si el pedido la continúa (`detectContinuation`). La fija `runTaskLoop` al empezar; la leen `pending` y el registro inicial de `recalled`. */
  thread: PreviousTask | null;
  /** Lo último que dijo Decisión 5 (`confirmCompletion`): la probabilidad de `request_complete`, o `null` si no respondió. */
  lastCompletion: number | null;
  /** Cuánto cubre la primera lista de pendientes lo que pide la solicitud (`covers` de Decisión, la midió `measureListCoverage`); `null` si no se midió (lista de una sola acción o Decisión no respondió). Lo usa `confirmCompletion`. */
  listCoverage: number | null;
  /** El LLM generativo no estuvo disponible en esta tarea: la respuesta final no lo consulta y va directo a la de respaldo. */
  llmDown: boolean;
}

const createExecutionState = (): TaskExecutionState => ({ thread: null, lastCompletion: null, listCoverage: null, llmDown: false });

export interface EngineEnv {
  readonly ctx: TaskContext;
  readonly runtime: TaskRuntime;
  readonly deps: EngineDeps;
  /** Decision con la captura aplicada (sin `sink`, es el de `deps`). */
  readonly decision: IActionDecision;
  /** LLM con la captura aplicada (sin `sink`, es el de `deps`). */
  readonly llm: EngineLLM;
  readonly sink: CaptureSink;
  /** Lo vivo de la tarea que no es del contexto (hilo, última respuesta de D5, LLM caído): ver `TaskExecutionState`. */
  readonly state: TaskExecutionState;
  /** Proveedor de memoria de hechos del usuario (`deps.memoryProvider`); `null` = sin memoria. */
  readonly memory: MemoryProvider | null;
}

/**
 * Memoria por tarea de las decisiones: la misma entrada dentro de una tarea da la misma respuesta sin volver a consultar al
 * modelo (reproducibilidad exacta; 8 de 116 consultas de D1 y D2 eran idénticas, todas en tareas en bucle). Vive con la tarea: sin invalidación.
 * Solo se guardan las respuestas válidas; un fallo se vuelve a consultar. Sin cambios de comportamiento si la entrada no se repite.
 */
export function memoizeDecision(decision: IActionDecision): IActionDecision {
  const cache = new Map<string, unknown>();
  const memo = <I, O>(stage: string, call: (input: I, signal?: AbortSignal) => Promise<O>) =>
    async (input: I, signal?: AbortSignal): Promise<O> => {
      let key: string | null = null;
      try {
        key = `${stage}\u0000${JSON.stringify(input)}`;
      } catch {
        key = null; // entrada no serializable: se consulta siempre
      }
      if (key !== null && cache.has(key)) return cache.get(key) as O;
      const result = await call(input, signal);
      if (key !== null) cache.set(key, result);
      return result;
    };
  const { continuation, firstQuery, checkDependencies, selectReads, checkCoverage, classifyItems, checkDeliverables, placeNamed } = {
    placeNamed: decision.placeNamed?.bind(decision),
    checkDeliverables: decision.checkDeliverables?.bind(decision),
    classifyItems: decision.classifyItems?.bind(decision),
    checkCoverage: decision.checkCoverage?.bind(decision),
    selectReads: decision.selectReads?.bind(decision),
    checkDependencies: decision.checkDependencies?.bind(decision),
    continuation: decision.continuation?.bind(decision),
    firstQuery: decision.firstQuery?.bind(decision),
  };
  return {
    chooseRoute: memo("route", (i, s) => decision.chooseRoute(i, s)),
    chooseTool: memo("tool", (i, s) => decision.chooseTool(i, s)),
    reviewArgs: memo("review", (i, s) => decision.reviewArgs(i, s)),
    verifyResult: memo("verify", (i, s) => decision.verifyResult(i, s)),
    checkCompletion: memo("completion", (i, s) => decision.checkCompletion(i, s)),
    ...(checkDependencies === undefined ? {} : { checkDependencies: memo("dependencies", (i: DependencyDecisionInput, s?: AbortSignal) => checkDependencies(i, s)) }),
    ...(selectReads === undefined ? {} : { selectReads: memo("reads", (i: ReadSelectionInput, s?: AbortSignal) => selectReads(i, s)) }),
    ...(checkCoverage === undefined ? {} : { checkCoverage: memo("coverage", (i: CoverageDecisionInput, s?: AbortSignal) => checkCoverage(i, s)) }),
    ...(classifyItems === undefined ? {} : { classifyItems: memo("item_kind", (i: ItemKindDecisionInput, s?: AbortSignal) => classifyItems(i, s)) }),
    ...(checkDeliverables === undefined ? {} : { checkDeliverables: memo("deliverable_use", (i: DeliverableUseInput, s?: AbortSignal) => checkDeliverables(i, s)) }),
    ...(placeNamed === undefined ? {} : { placeNamed: memo("place_named", (i: PlaceNamedInput, s?: AbortSignal) => placeNamed(i, s)) }),
    ...(continuation === undefined ? {} : { continuation: memo("continuation", (i: ContinuationInput, s?: AbortSignal) => continuation(i, s)) }),
    ...(firstQuery === undefined ? {} : { firstQuery: memo("first_query", (i: FirstQueryInput, s?: AbortSignal) => firstQuery(i, s)) }),
  };
}

export function createEngineEnv(ctx: TaskContext, runtime: TaskRuntime, deps: EngineDeps): EngineEnv {
  const sink = deps.sink ?? NULL_SINK;
  const version = (): number => ctx.n;
  const memory: MemoryProvider | null = deps.memoryProvider ?? null;
  return {
    ctx,
    runtime,
    deps,
    sink,
    memory,
    state: createExecutionState(),
    decision: memoizeDecision(deps.sink ? captureDecision(deps.decision, sink, version) : deps.decision),
    llm: deps.sink ? captureLlm(deps.llm, sink, version) : deps.llm,
  };
}
