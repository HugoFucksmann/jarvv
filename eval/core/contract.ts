/**
 * eval/core/contract.ts
 *
 * Fachada única de constantes, adaptadores, tipos y helpers de producción (`src/core/`) que usa `eval/`.
 * Las variantes bajo `eval/variants/` siguen importando directo desde `src/core/` (o desde aquí para etapas
 * retiradas de `src/`), mientras que toda la infraestructura de `eval/` (`core/`, `stages/`, `auto/`,
 * `cross.ts`, `psvalid.ts`) consume producción a través de este módulo.
 */

import { BUDGET } from "../../src/core/budget.ts";
import type { JarvisConfig } from "../../src/core/config/schema.ts";
import type { DecisionAttempt } from "../../src/core/contracts.ts";
import type { TaskContext } from "../../src/core/ctx/index.ts";
import { pendingInput } from "../../src/core/engine/shared/decisionInputs.ts";
import type { StepFailureCause } from "../../src/core/engine/shared/outcomes.ts";
import type { UserEnvironment } from "../../src/core/environment.ts";
import { DECISION_PROMPTS, PROMPTS } from "../../src/core/models/prompts.ts";
import { validateArgs as prodValidateArgs } from "../../src/core/models/qwen.ts";
import type { PromptSet as ProdPromptSet, StageRequest } from "../../src/core/models/stageRequests.ts";
import { THRESHOLDS } from "../../src/core/thresholds.ts";
import type { DecisionQuestion } from "../../src/core/types/decision.ts";
import type { ProviderTool } from "../../src/core/types/provider.ts";
import { EXECUTABLE_ROUTES, isExecutableRoute } from "../../src/core/types/routes.ts";
import { isRecord, schemaTypes as prodSchemaTypes } from "../../src/core/utils.ts";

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
export { STEP_FAILURE_CAUSES } from "../../src/core/engine/shared/outcomes.ts";
export type { StepFailureCause } from "../../src/core/engine/shared/outcomes.ts";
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
export type { StageRequest } from "../../src/core/models/stageRequests.ts";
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

// ───────────────────────── Compatibilidad (etapas retiradas de src/) ─────────────────────────

export const RECOVERY_ACTIONS = ["close", "rewrite_item", "replan"] as const;
export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number];
export const RECOVERY_KEY = "action";

export interface RecoveryDecisionInput {
  readonly request: string;
  readonly failed: string;
  readonly behind: readonly string[];
  readonly cause: StepFailureCause | null;
  readonly attempts: number;
}

export function recoveryInput(
  ctx: TaskContext,
  previous: readonly string[],
  cause: StepFailureCause | null,
  attempts: number,
): RecoveryDecisionInput {
  return {
    request: ctx.task.request,
    failed: previous[0] ?? "",
    behind: previous.slice(1),
    cause,
    attempts,
  };
}

function compatBuildRecovery(data: RecoveryDecisionInput): DecisionInput {
  const pending = [data.failed, ...data.behind].filter(Boolean);
  const state = [
    `REQUEST:\n${data.request}`,
    pending.length > 0 ? `PENDING:\n${pending.map((item, i) => `${i + 1}. ${item}`).join("\n")}` : null,
    [
      "### THE STEP THAT JUST FAILED",
      `Item: ${data.failed || "(none)"}`,
      `Why it failed: ${data.cause ?? "unknown"}`,
      `Attempts so far: ${data.attempts}`,
      `Items after it: ${data.behind.length === 0 ? "none" : data.behind.join(" | ")}`,
    ].join("\n"),
  ].filter(Boolean).join("\n\n");

  return {
    state,
    questions: {
      [RECOVERY_KEY]: {
        type: "choice" as const,
        instructions: "Choose how to recover after this step failed:",
        criteria: {
          rewrite_item: "Fixable issue on this step itself; rewrite or retry the item.",
          replan: "Missing prerequisite or dependency; rebuild the remaining plan.",
          close: "Unrecoverable or no viable path forward; stop the task.",
        },
      },
    },
  };
}

export const COMPAT_DECISION_PROMPTS = {
  ...DECISION_PROMPTS,
  buildRecovery: compatBuildRecovery,
};
export type CompatDecisionPrompts = typeof COMPAT_DECISION_PROMPTS;

export interface PlanFromViewInput {
  readonly view: string;
  readonly maxSteps: number;
  readonly catalog?: string;
}

export function planInput(ctx: TaskContext, feedback: string | null = null): PlanFromViewInput {
  const previous = ctx.find("steps", { state: "running" }).map((s) => s.instruction);
  const { view } = pendingInput(ctx, previous, feedback);
  return { view, maxSteps: BUDGET.maxSteps };
}

export function buildPlanSchema(maxSteps: number): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          properties: {
            goal: { type: "string" },
            suggested_mcp: { type: "string", enum: [...EXECUTABLE_ROUTES] },
            expected_outcome: { type: "string" },
          },
          required: ["goal", "suggested_mcp", "expected_outcome"],
          additionalProperties: false,
        },
      },
    },
    required: ["steps"],
    additionalProperties: false,
  };
}

const COMPAT_PLAN_VIEW = {
  SYSTEM:
    'You build a concrete step plan for the request. Reply only with JSON matching {"steps":[{"goal":"...","suggested_mcp":"...","expected_outcome":"..."}]} using valid routes.',
  buildUserPrompt(data: PlanFromViewInput): string {
    return [
      data.view,
      `MAX_STEPS: ${data.maxSteps}`,
      `ROUTES: ${EXECUTABLE_ROUTES.join(", ")}`,
      data.catalog ? `CATALOG:\n${data.catalog}` : null,
    ].filter(Boolean).join("\n\n");
  },
};

export const COMPAT_PROMPTS = {
  ...PROMPTS,
  PLAN_VIEW: COMPAT_PLAN_VIEW,
};
export type PromptSet = ProdPromptSet & {
  PLAN_VIEW: {
    SYSTEM: string;
    buildUserPrompt: (data: PlanFromViewInput) => string;
  };
};

export function planStageRequest(
  input: PlanFromViewInput,
  config: Pick<JarvisConfig, "qwenMaxTokens" | "thinking">,
  prompts: PromptSet = COMPAT_PROMPTS,
): StageRequest {
  return {
    stage: "plan",
    system: prompts.PLAN_VIEW.SYSTEM,
    user: prompts.PLAN_VIEW.buildUserPrompt(input),
    json: true,
    schema: buildPlanSchema(input.maxSteps),
    maxTokens: config.qwenMaxTokens?.final ?? BUDGET.pending.maxTokens,
    thinking: false,
  };
}

// ───────────────────────── Prompts de una variante ─────────────────────────

/**
 * Los prompts que una variante reemplaza, siempre ENTEROS: una vista generativa completa (`PROMPTS.<vista>`, con todas sus
 * piezas) o un constructor de decisión completo (`DECISION_PROMPTS.<constructor>`). No hay reemplazo por pieza ni se fusiona con
 * producción: lo que la variante no nombra usa el prompt de producción tal cual.
 */
export interface VariantPrompts {
  PROMPTS?: { [K in keyof PromptSet]?: PromptSet[K] };
  DECISION_PROMPTS?: Partial<CompatDecisionPrompts>;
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

/** Parser compatible para `plan` (`{"steps":[{"goal","suggested_mcp","expected_outcome"}]}`). */
export function parsePlanStepsResult(raw: unknown, firstId: number, allowEmpty: boolean): { steps: ParsedPlanStep[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "'steps' debe ser un arreglo" };
  if (!allowEmpty && raw.length === 0) return { error: "'steps' no puede estar vacío" };
  if (raw.length > BUDGET.maxSteps) return { error: `máximo ${BUDGET.maxSteps} pasos; se recibieron ${raw.length}` };

  const steps: ParsedPlanStep[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isRecord(item)) return { error: `paso ${i + 1}: debe ser un objeto` };
    const goal = typeof item.goal === "string" ? item.goal.trim() : "";
    const route = typeof item.suggested_mcp === "string" ? item.suggested_mcp.trim() : "";
    const expectedOutcome = typeof item.expected_outcome === "string" ? item.expected_outcome.trim() : "";
    if (!goal) return { error: `paso ${i + 1}: falta 'goal'` };
    if (!isExecutableRoute(route)) return { error: `paso ${i + 1}: 'suggested_mcp' inválido (${route || "vacío"})` };
    if (!expectedOutcome) return { error: `paso ${i + 1}: falta 'expected_outcome'` };
    steps.push({ id: `s${firstId + i}`, instruction: goal, route, expectedOutcome });
  }
  return { steps };
}
