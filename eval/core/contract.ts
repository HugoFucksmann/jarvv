/**
 * eval/core/contract.ts
 *
 * Fachada única de constantes, adaptadores, tipos y helpers de producción (`src/core/`) que usa `eval/`.
 * Las variantes bajo `eval/variants/` siguen importando directo desde `src/core/`, mientras que toda la
 * infraestructura de `eval/` (`core/`, `stages/`, `auto/`, `cross.ts`, `psvalid.ts`) consume producción a
 * través de este módulo.
 */

import { BUDGET } from "../../src/core/budget.ts";
import type { DecisionAttempt } from "../../src/core/contracts.ts";
import type { UserEnvironment } from "../../src/core/environment.ts";
import { DECISION_PROMPTS } from "../../src/core/models/prompts.ts";
import { validateArgs as prodValidateArgs } from "../../src/core/models/qwen.ts";
import type { PromptSet } from "../../src/core/models/stageRequests.ts";
import { THRESHOLDS } from "../../src/core/thresholds.ts";
import type { DecisionQuestion } from "../../src/core/types/decision.ts";
import type { ProviderTool } from "../../src/core/types/provider.ts";
import { schemaTypes as prodSchemaTypes } from "../../src/core/utils.ts";

// ───────────────────────── Reexportado desde src ─────────────────────────

export { BUDGET } from "../../src/core/budget.ts";
export { THRESHOLDS } from "../../src/core/thresholds.ts";
export { CALL_STATUSES, VERDICT_REASONS } from "../../src/core/ctx/types.ts";
export { ConfigManager } from "../../src/core/config/manager.ts";
export { create } from "../../src/core/ctx/index.ts";
export type {
  Call,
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
  renderArgsView,
  reviewInput,
  reviewViewOptions,
  routeInput,
  routeViewOptions,
  toolInput,
  verifyInput,
} from "../../src/core/engine/shared/decisionInputs.ts";
export { clipArgs, clipWithin } from "../../src/core/engine/shared/args.ts";
export { isReadOnlyCall } from "../../src/core/policy/readOnly.ts";
export { expandPathAliases, redirectKnownFolders } from "../../src/core/tools/filePaths.ts";
export { environmentEntries, recordRecalled } from "../../src/core/engine/shared/recalled.ts";
export { previousTaskOf } from "../../src/core/engine/task/thread.ts";
export const CONTINUATION_KEY = "follow";
export const CONTINUATION_APPROVE = THRESHOLDS.continuation;
export const COMPLETION_APPROVE = THRESHOLDS.completion.approve;
export const FIRST_QUERY_KINDS = ["chat", "single", "multi"] as const;
export const FIRST_QUERY_CHAT_APPROVE = THRESHOLDS.firstQuery.chat;
export const FIRST_QUERY_MULTI_APPROVE = THRESHOLDS.firstQuery.multi;
export { firstQueryKind } from "../../src/core/types/firstQuery.ts";
export type { FirstQueryKind } from "../../src/core/types/firstQuery.ts";
export { knownVerifyAnswers } from "../../src/core/engine/call/postcondition.ts";
export { analyzePowerShell } from "../../src/core/engine/call/precheck/powershell.ts";
export { collectSources } from "../../src/core/engine/call/precheck/sources.ts";
export { precheckCall } from "../../src/core/engine/call/precheck/rules.ts";
export type {
  CommandAnalyzer,
  CommandReport,
  PrecheckFinding,
  PrecheckSources,
} from "../../src/core/engine/call/precheck/types.ts";
export const MAY_BE_EMPTY = new Set(["content", "text", "data", "body", "input"]);
export const OK_APPROVE = THRESHOLDS.verify.ok;
export const NOUL_APPROVE = THRESHOLDS.verify.cumple;
export { VERIFY_APPROVE, reviewOutcome } from "../../src/core/engine/call/verify.ts";
export type { UserEnvironment } from "../../src/core/environment.ts";
export { ARGS_REVIEWS, COMPLETION_KEY } from "../../src/core/contracts.ts";
export type {
  CoverageDecisionInput,
  DependencyDecisionInput,
  PreviousTask,
  ReadSelectionInput,
  RequirementsDecisionInput,
  RequirementVerdict,
} from "../../src/core/contracts.ts";
export {
  Decision20Engine,
  JUDGE_BATCH,
  parseAnswersObject,
  validateAnswer,
} from "../../src/core/models/decision.ts";
export {
  upperLevelsMass,
} from "../../src/core/types/decision.ts";
export type {
  DecisionAnswer,
  DecisionAnswerChoice,
  DecisionAnswerNoul,
  DecisionAnswerScore,
  DecisionQuestion,
} from "../../src/core/types/decision.ts";
export {
  DECISION_PROMPTS,
  DELIVERED_LEVELS,
  PROMPTS,
  ROUTE_OBJECTS,
  ROUTE_QUESTION,
  retryNote,
  shortDesc,
} from "../../src/core/models/prompts.ts";
export {
  MIN_COMPLETION_TOKENS,
  QwenEngine,
  parseJsonObject,
  parsePendingList,
  stripThink,
} from "../../src/core/models/qwen.ts";
export { resultText } from "../../src/core/render/shared.ts";
export {
  escalatedTemperature,
  argumentsStageRequest,
  BASE_TEMPERATURE,
  finalStageRequest,
  pendingStageRequest,
  questionStageRequest,
  RETRY_TEMPERATURE,
  RETRY_TOKEN_FACTOR,
  TRUNCATED as TRUNCATED_ERROR,
} from "../../src/core/models/stageRequests.ts";
export type { PromptSet, StageRequest } from "../../src/core/models/stageRequests.ts";
export { estimateTokens, postJson, TransportError } from "../../src/core/models/transport.ts";
export { renderAsk, renderFinal } from "../../src/core/render/index.ts";
export { chatCompletionsUrl } from "../../src/core/models/chatUrl.ts";
export { applyDestination, argsMax, getToolPolicy, isKnownTool, serverOf, SYSTEM_TOOL_MANIFEST } from "../../src/core/tools/manifest.ts";
export { approvalTierOf } from "../../src/core/policy/tiers.ts";
export { blacklistMatch, compileBlacklist } from "../../src/core/policy/blacklist.ts";
export type { ProviderTool as MCPTool } from "../../src/core/types/provider.ts";
export { LLM_TRANSPORT_BACKOFF_MS, LLM_TRANSPORT_RETRIES } from "../../src/core/types/limits.ts";
export { EXECUTABLE_ROUTES, isExecutableRoute } from "../../src/core/types/routes.ts";
export type { ExecutableRoute } from "../../src/core/types/routes.ts";
export { clip, isRecord } from "../../src/core/utils.ts";
export { searchQuestion } from "../../src/tools/web/args.ts";
export { JUDGE_FOUND } from "../../src/tools/web/webSearchProvider.ts";

/** Error que producción devuelve al modelo cuando la salida JSON no se puede extraer (texto idéntico). */
export const NOT_JSON_ERROR = "la respuesta no es un objeto JSON válido";
export const LLM_INVALID_OUTPUT_RETRIES = BUDGET.invalidResponseRetries;
export const MAX_STEPS = BUDGET.maxSteps;

// ───────────────────────── Prompts de una variante ─────────────────────────

export type DecisionPromptSet = typeof DECISION_PROMPTS;

/**
 * Los prompts que una variante reemplaza, siempre ENTEROS: una vista generativa completa (`PROMPTS.<vista>`, con todas sus
 * piezas) o un constructor de decisión completo (`DECISION_PROMPTS.<constructor>`). No hay reemplazo por pieza ni se fusiona con
 * producción: lo que la variante no nombra usa el prompt de producción tal cual.
 */
export interface VariantPrompts {
  PROMPTS?: { [K in keyof PromptSet]?: PromptSet[K] };
  DECISION_PROMPTS?: Partial<DecisionPromptSet>;
}

// ───────────────────────── Tipos locales ─────────────────────────

/** Datos del prompt de argumentos desde la vista (`src/core/models/prompts.ts`). */
export interface ArgsViewPromptData {
  tool: ProviderTool;
  cleanedSchema: Record<string, unknown>;
  environment: UserEnvironment;
  view: string;
  memory?: readonly string[];
}

/** Datos del prompt de la pregunta al usuario (`src/core/models/prompts.ts`). */
export interface QuestionPromptData {
  view: string;
}

/** Entrada/salida de constructores `DECISION_PROMPTS` (`src/core/models/prompts.ts`). */
export interface DecisionInput {
  state: string;
  questions: Record<string, DecisionQuestion>;
}

/** Entrada del juez de fragmentos (`src/core/models/prompts.ts`). */
export interface FragmentJudgeInput {
  need: string;
  fragments: readonly string[];
}

/** Si el último intento con esa clave (ruta o herramienta) falló. */
export const lastFailedBy = (attempts: readonly DecisionAttempt[], key: (a: DecisionAttempt) => string): Map<string, boolean> => {
  const m = new Map<string, boolean>();
  for (const a of attempts) m.set(key(a), a.failed);
  return m;
};

/** Sustituye a `MCPTool["inputSchema"]`. */
export interface ToolInputSchema {
  type?: string;
  properties?: Record<string, unknown>;
  required?: string[];
  additionalProperties?: unknown;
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
