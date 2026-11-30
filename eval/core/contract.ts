/**
 * eval/core/contract.ts
 *
 * Fachada única de constantes, adaptadores, tipos y helpers de producción (`src/core/`) que usa `eval/`.
 * Las variantes bajo `eval/variants/` siguen importando directo desde `src/core/` por compatibilidad,
 * mientras que toda la infraestructura de `eval/` (`core/`, `stages/`, `auto/`, `cross.ts`, `psvalid.ts`)
 * consume producción a través de este módulo.
 */

import { BUDGET } from "../../src/core/budget.ts";
import type { DECISION_PROMPTS } from "../../src/core/models/prompts.ts";
import type { PromptSet } from "../../src/core/models/stageRequests.ts";
import { NOT_JSON, parsePlanSteps as prodParsePlanSteps, validateArgs as prodValidateArgs } from "../../src/core/models/qwen.ts";
import { schemaTypes as prodSchemaTypes } from "../../src/core/utils.ts";

// ───────────────────────── Reexportado desde src ─────────────────────────

export { BUDGET } from "../../src/core/budget.ts";
export { CALL_STATUSES, VERDICT_REASONS } from "../../src/core/ctx/types.ts";
export { ConfigManager } from "../../src/core/config.ts";
export { create } from "../../src/core/ctx/index.ts";
export type {
  CallStatus,
  ContextData,
  JsonObject,
  Op,
  StepState,
  StopReason,
  TaskContext,
  TerminalTaskState,
  VerdictReason,
} from "../../src/core/ctx/index.ts";
export {
  argsInput,
  askRenderOptions,
  completionInput,
  finalRenderOptions,
  finalViewOptions,
  pendingInput,
  planInput,
  recoveryInput,
  renderArgsView,
  reviewInput,
  reviewViewOptions,
  routeInput,
  routeViewOptions,
  toolInput,
  verifyInput,
} from "../../src/core/engine/adapters.ts";
export { clipWithin } from "../../src/core/engine/args.ts";
export { expandPathAliases, redirectKnownFolders } from "../../src/core/tools/filePaths.ts";
export { environmentEntries, recordRecalled } from "../../src/core/engine/recalled.ts";
export { CONTINUATION_APPROVE, previousTaskOf } from "../../src/core/engine/thread.ts";
export const CONTINUATION_KEY = "follow";
export { COMPLETION_APPROVE } from "../../src/core/engine/completion.ts";
export { FIRST_QUERY_CHAT_APPROVE, FIRST_QUERY_KINDS, FIRST_QUERY_MULTI_APPROVE, firstQueryKind } from "../../src/core/engine/firstQuery.ts";
export type { FirstQueryKind } from "../../src/core/types/firstQuery.ts";
export { STEP_FAILURE_CAUSES } from "../../src/core/engine/outcomes.ts";
export type { StepFailureCause } from "../../src/core/engine/outcomes.ts";
export { knownVerifyAnswers } from "../../src/core/engine/postcondition.ts";
export { analyzePowerShell, collectSources, MAY_BE_EMPTY, precheckCall } from "../../src/core/engine/precheck.ts";
export type { CommandAnalyzer, CommandReport, PrecheckFinding, PrecheckSources } from "../../src/core/engine/precheck.ts";
export { NOUL_APPROVE, OK_APPROVE, VERIFY_APPROVE, reviewOutcome } from "../../src/core/engine/verify.ts";
export type { UserEnvironment } from "../../src/core/environment.ts";
export { ARGS_REVIEWS, COMPLETION_KEY, RECOVERY_ACTIONS, RECOVERY_KEY } from "../../src/core/contracts.ts";
export type { PreviousTask } from "../../src/core/contracts.ts";
export { JUDGE_BATCH, parseAnswersObject, validateAnswer } from "../../src/core/models/decision.ts";
export { DECISION_PROMPTS, PROMPTS, retryNote } from "../../src/core/models/prompts.ts";
export { parseJsonObject, parsePendingList, stripThink } from "../../src/core/models/qwen.ts";
export {
  escalatedTemperature,
  argumentsStageRequest,
  BASE_TEMPERATURE,
  finalStageRequest,
  pendingStageRequest,
  planStageRequest,
  planViewSchema as buildPlanSchema,
  questionStageRequest,
  RETRY_TEMPERATURE,
  RETRY_TOKEN_FACTOR,
  TRUNCATED as TRUNCATED_ERROR,
} from "../../src/core/models/stageRequests.ts";
export type { PromptSet, StageRequest } from "../../src/core/models/stageRequests.ts";
export { estimateTokens, postJson, TransportError } from "../../src/core/models/transport.ts";
export { renderAsk, renderFinal } from "../../src/core/render/index.ts";
export { chatCompletionsUrl } from "../../src/core/models/chatUrl.ts";
export { MIN_COMPLETION_TOKENS } from "../../src/core/models/qwen.ts";
export { applyDestination, argsMax, getToolPolicy, isKnownTool, serverOf, SYSTEM_TOOL_MANIFEST } from "../../src/core/tools/manifest.ts";
export { approvalTierOf } from "../../src/core/policy/tiers.ts";
export { blacklistMatch, compileBlacklist } from "../../src/core/policy/blacklist.ts";
export type { MCPTool } from "../../src/core/types.ts";
export { LLM_TRANSPORT_BACKOFF_MS, LLM_TRANSPORT_RETRIES } from "../../src/core/types/limits.ts";
export { EXECUTABLE_ROUTES, isExecutableRoute } from "../../src/core/types/routes.ts";
export type { ExecutableRoute } from "../../src/core/types/routes.ts";
export { isRecord } from "../../src/core/utils.ts";
export { JUDGE_FOUND, JUDGE_PARTIAL } from "../../src/tools/web/webSearchProvider.ts";

/** Error que producción devuelve al modelo cuando la salida JSON no se puede extraer (texto idéntico). */
export const NOT_JSON_ERROR = NOT_JSON;
export const LLM_INVALID_OUTPUT_RETRIES = BUDGET.invalidResponseRetries;
export const MAX_STEPS = BUDGET.maxSteps;

// ───────────────────────── Prompts de una variante ─────────────────────────

/**
 * Los prompts que una variante reemplaza, siempre ENTEROS: una vista generativa completa (`PROMPTS.<vista>`, con todas sus
 * piezas) o un constructor de decisión completo (`DECISION_PROMPTS.<constructor>`). No hay reemplazo por pieza ni se fusiona con
 * producción: lo que la variante no nombra usa el prompt de producción tal cual.
 */
export interface VariantPrompts {
  PROMPTS?: { [K in keyof PromptSet]?: PromptSet[K] };
  DECISION_PROMPTS?: Partial<typeof DECISION_PROMPTS>;
}

// ───────────────────────── Tipos locales ─────────────────────────

/** Sustituye a `MCPTool["inputSchema"]`. */
export interface ToolInputSchema {
  type?: string;
  properties?: Record<string, unknown>;
  required?: string[];
  additionalProperties?: unknown;
}

/** Sustituye al `PlanStep` de producción (distinto del `PlanStep` de salida en `types.ts`). */
export interface ParsedPlanStep {
  id: string;
  instruction: string;
  route: string;
  expectedOutcome: string;
}

// ───────────────────────── Adaptadores de firma ─────────────────────────

/** Tipos JSON Schema que admite un nodo, incluyendo ramas anyOf/oneOf. */
export function schemaTypes(schema: unknown): string[] {
  return [...prodSchemaTypes(schema)];
}

/** Texto de error de `validateArgs` tal como lo recibe el modelo en el reintento (los problemas unidos con `; `, como producción). */
export function argsProblemText(problems: string[]): string {
  return problems.join("; ");
}

/** Valida los argumentos contra el schema (nivel superior). Devuelve la lista de problemas; vacía = válido. */
export function validateArgs(args: Record<string, unknown>, schema: ToolInputSchema): string[] {
  const problem = prodValidateArgs(args, schema as Parameters<typeof prodValidateArgs>[1]);
  return problem === null ? [] : problem.split("; ");
}

/** `parsePlanSteps` de producción sin adaptar: `{ steps }` o `{ error }` con el texto exacto que recibe el modelo en el reintento. */
export function parsePlanStepsResult(raw: unknown, firstId: number, allowEmpty: boolean): { steps: ParsedPlanStep[] } | { error: string } {
  const parsed = prodParsePlanSteps(raw, firstId, allowEmpty);
  return "error" in parsed ? parsed : { steps: parsed.steps as ParsedPlanStep[] };
}
