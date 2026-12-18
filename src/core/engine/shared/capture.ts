/**
 * JARVIS Core — Puntos de captura para la traza.
 *
 * El motor no sabe de ids de llamada ni de la traza: solo ofrece un receptor opcional (`CaptureSink`, vacío por
 * defecto) y envoltorios que miden y reportan lo que cruza los bordes: las consultas a los modelos y `callTool`. Cada
 * evento lleva `n`, la versión del contexto al empezar la consulta; el registrador lo enlaza con el `change`
 * correspondiente y con su paso. Los eventos no contienen ids. Un fallo del receptor nunca afecta al motor.
 *
 * Criterio: el motor solo conoce de `trace/` el receptor (`trace/sink.ts`: tipos y `NULL_SINK`); el registrador y el formato (`recorder.ts`, `format.ts`) los usa solo la
 * fachada de tareas. Sin `trace/recorder.ts` y `format.ts` el motor funciona igual; `sink.ts` es el único archivo que el motor necesita de esa carpeta.
 */

import { type LaneMeter, meterLane } from "../../laneMeter.ts";
import type { ToolProvider } from "../../tools/provider.ts";
import type { ToolCallOptions } from "../../tools/provider.ts";
import type { ProviderCallResult } from "../../types/provider.ts";
import type { StageId } from "../../types/stages.ts";
import { errorMessage, isRecord } from "../../utils.ts";
import type { ContinuationInput, CoverageDecisionInput, DependencyDecisionInput, ItemKindDecisionInput, DeliverableUseInput, PlaceNamedInput, EngineLLM, ChatInput, FindingInput, ReplanInput, FirstQueryInput, IActionDecision, ReadSelectionInput } from "../../contracts.ts";
import type { CaptureSink } from "../../trace/sink.ts";

export { NULL_SINK } from "../../trace/sink.ts";
export type { CaptureSink, LlmCapture, ToolCapture } from "../../trace/sink.ts";

function safely(action: () => void): void {
  try {
    action();
  } catch (error) {
    console.error("[Capture] el receptor falló:", error);
  }
}

/** `rawInput` y `rawOutput` de un resultado o de un error de un modelo (`error.raw`), sin depender de su tipo exacto. */
function rawOf(source: unknown): { input: string | null; output: string | null } {
  if (!isRecord(source)) return { input: null, output: null };
  return {
    input: typeof source.rawInput === "string" ? source.rawInput : null,
    output: typeof source.rawOutput === "string" ? source.rawOutput : null,
  };
}

async function observe<T>(stage: StageId, sink: CaptureSink, version: () => number, call: () => Promise<T>): Promise<T> {
  const n = version();
  const startedAt = Date.now();
  // La espera de turno en el carril, aparte: sin ella, una consulta lenta por estar detrás de otra no se distingue de un modelo lento.
  const meter: LaneMeter = { waitMs: 0 };
  try {
    const result = await meterLane(meter, call);
    const raw = rawOf(result);
    safely(() => sink.llm({ stage, n, startedAt, durationMs: Date.now() - startedAt, laneWaitMs: meter.waitMs, input: raw.input, output: raw.output, error: null }));
    return result;
  } catch (error) {
    const raw = rawOf(isRecord(error) ? error.raw : undefined);
    safely(() =>
      sink.llm({ stage, n, startedAt, durationMs: Date.now() - startedAt, laneWaitMs: meter.waitMs, input: raw.input, output: raw.output, error: errorMessage(error) }),
    );
    throw error;
  }
}

/** Envuelve el cliente del LLM: `generateArgumentsFromView` (`args`), `generateQuestion` (`question`), `generatePendingFromView` (`pending`) y `generateFinalFromView` (`final`). */
export function captureLlm(llm: EngineLLM, sink: CaptureSink, version: () => number): EngineLLM {
  return {
    generateArgumentsFromView: (input, signal) => observe("args", sink, version, () => llm.generateArgumentsFromView(input, signal)),
    generateQuestion: (input, signal) => observe("question", sink, version, () => llm.generateQuestion(input, signal)),
    generatePendingFromView: (input, signal) => observe("pending", sink, version, () => llm.generatePendingFromView(input, signal)),
    generateReplaceFromView: (input, signal) => observe("replace", sink, version, () => llm.generateReplaceFromView(input, signal)),
    generateFinalFromView: (input, signal) => observe("final", sink, version, () => llm.generateFinalFromView(input, signal)),
    ...(llm.generateReplan === undefined ? {} : { generateReplan: (input: ReplanInput, signal?: AbortSignal) => observe("replan", sink, version, () => (llm.generateReplan as NonNullable<EngineLLM["generateReplan"]>)(input, signal)) }),
    ...(llm.generateChat === undefined ? {} : { generateChat: (input: ChatInput, signal?: AbortSignal) => observe("chat", sink, version, () => (llm.generateChat as NonNullable<EngineLLM["generateChat"]>)(input, signal)) }),
    ...(llm.extractFinding === undefined ? {} : { extractFinding: (input: FindingInput, signal?: AbortSignal) => observe("finding", sink, version, () => (llm.extractFinding as NonNullable<EngineLLM["extractFinding"]>)(input, signal)) }),
  };
}

/**
 * Envuelve Decision: `chooseRoute` (`route`), `chooseTool` (`tool`), `reviewArgs` (`review`), `verifyResult` (`verify`), `checkCompletion` (`completion`) y `firstQuery` (`first_query`, si existe).
 */
export function captureDecision(
  decision: IActionDecision,
  sink: CaptureSink,
  version: () => number,
): IActionDecision {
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
    chooseRoute: (input, signal) => observe("route", sink, version, () => decision.chooseRoute(input, signal)),
    chooseTool: (input, signal) => observe("tool", sink, version, () => decision.chooseTool(input, signal)),
    reviewArgs: (input, signal) => observe("review", sink, version, () => decision.reviewArgs(input, signal)),
    verifyResult: (input, signal) => observe("verify", sink, version, () => decision.verifyResult(input, signal)),
    checkCompletion: (input, signal) => observe("completion", sink, version, () => decision.checkCompletion(input, signal)),
    ...(checkDependencies === undefined ? {} : { checkDependencies: (input: DependencyDecisionInput, signal?: AbortSignal) => observe("dependencies", sink, version, () => checkDependencies(input, signal)) }),
    ...(selectReads === undefined ? {} : { selectReads: (input: ReadSelectionInput, signal?: AbortSignal) => observe("reads", sink, version, () => selectReads(input, signal)) }),
    ...(checkCoverage === undefined ? {} : { checkCoverage: (input: CoverageDecisionInput, signal?: AbortSignal) => observe("coverage", sink, version, () => checkCoverage(input, signal)) }),
    ...(classifyItems === undefined ? {} : { classifyItems: (input: ItemKindDecisionInput, signal?: AbortSignal) => observe("item_kind", sink, version, () => classifyItems(input, signal)) }),
    ...(checkDeliverables === undefined ? {} : { checkDeliverables: (input: DeliverableUseInput, signal?: AbortSignal) => observe("deliverable_use", sink, version, () => checkDeliverables(input, signal)) }),
    ...(placeNamed === undefined ? {} : { placeNamed: (input: PlaceNamedInput, signal?: AbortSignal) => observe("place_named", sink, version, () => placeNamed(input, signal)) }),
    ...(continuation === undefined ? {} : { continuation: (input: ContinuationInput, signal?: AbortSignal) => observe("continuation", sink, version, () => continuation(input, signal)) }),
    ...(firstQuery === undefined ? {} : { firstQuery: (input: FirstQueryInput, signal?: AbortSignal) => observe("first_query", sink, version, () => firstQuery(input, signal)) }),
  };
}

/**
 * Envuelve `callTool` de un servidor MCP. Devuelve la función que `runCall` usa para despachar. Si la llamada se
 * cancela en vuelo, el evento llega cuando la herramienta termina (el resultado tardío se descarta, pero se captura).
 */
export function captureCallTool(
  server: Pick<ToolProvider, "name" | "callTool">,
  sink: CaptureSink,
): (tool: string, args: Record<string, unknown>, options?: ToolCallOptions) => Promise<ProviderCallResult> {
  return async (tool, args, options) => {
    const startedAt = Date.now();
    try {
      const result = await server.callTool(tool, args, options);
      safely(() => sink.tool({ provider: server.name, tool, args, startedAt, durationMs: Date.now() - startedAt, result, error: null }));
      return result;
    } catch (error) {
      safely(() =>
        sink.tool({ provider: server.name, tool, args, startedAt, durationMs: Date.now() - startedAt, result: null, error: errorMessage(error) }),
      );
      throw error;
    }
  };
}