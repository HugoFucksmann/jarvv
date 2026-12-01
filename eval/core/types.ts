/**
 * eval/core/types.ts
 *
 * Tipos del eval de prompts (esquema v3). Importa tipos de `contract.ts` (que los reexporta desde `src/`).
 * Un solo formato de caso (el escenario, `scenario.ts`) y un solo formato de variante (prompts enteros, `Variant`).
 */

import type { PrecheckSources, ToolInputSchema, UserEnvironment, VariantPrompts } from "./contract.ts";

/** Versión del esquema de salida. Incrementar al cambiar campos incompatibles. */
export const SCHEMA_VERSION = 3 as const;

// ───────────────────────── Etapas ─────────────────────────

export type DecisionStage =
  | "d0"
  | "route"
  | "tool_choice"
  | "args_review"
  | "result_verification"
  | "fragment_judge"
  | "d5"
  | "recovery"
  | "continuation"
  | "requirements"
  | "dependencies"
  | "read_selection"
  | "list_coverage";
export type GenerativeStage = "plan" | "arguments" | "final" | "question" | "pending";
export type StageName = DecisionStage | GenerativeStage;

// ───────────────────────── Caso ─────────────────────────

export type ChoiceQ = { type: "choice"; instructions: string; criteria: Record<string, string> };
export type NoulQ = { type: "noul"; instructions: string; criteria?: { true: string; false: string } };
export type ScoreQ = { type: "score"; instructions: string; criteria: readonly string[] };

export interface DecisionRequest {
  type: "decision";
  state: string;
  /** Al menos una pregunta. Se envían tal cual (se conservan campos adicionales). */
  questions: Record<string, ChoiceQ | NoulQ | ScoreQ>;
}

export interface GenerativeRequest {
  type: "generative";
  system: string;
  /** Ya incluye todo lo que producción envía. */
  user: string;
  /** true → pide JSON. */
  json: boolean;
  /** Con schema → json_schema; json sin schema → json_object; sin json → sin response_format. */
  schema?: Record<string, unknown>;
  /** Default "plan"; solo aplica con schema. */
  schemaName?: string;
  maxTokens: number;
  temperature: number;
  thinking: boolean;
  /** Gana sobre `thinking`. */
  reasoningEffort?: string;
  /**
   * `thinking` del reintento por salida inválida; sin él, el reintento conserva `thinking`. Producción lo fija en `final` (`false`:
   * un final vacío suele ser thinking que agotó el presupuesto). No viaja al modelo.
   */
  retryThinking?: boolean;
}

/**
 * Un caso ya armado: el escenario del dataset (`scenario`) más los prompts de la variante dan el `request`. El cargador lo arma;
 * un dataset no puede traer `request` (ver `datasets.ts`).
 */
export interface Case {
  /** Único dentro del dataset. */
  id: string;
  stage: StageName;
  /** Default []. */
  tags?: string[];
  description?: string;
  /** Adversarial: se reporta aparte. */
  isRaw?: boolean;
  /** Debe coincidir con el tipo de la etapa. */
  request: DecisionRequest | GenerativeRequest;
  expect: StageExpect;
  meta?: {
    /** `arguments`: inputSchema real de la herramienta; se usa para `validateArgs`, no se envía al modelo. */
    toolSchema?: ToolInputSchema;
    /** `arguments`: herramienta y entorno del escenario; con ellos el runner repite el pre-chequeo de producción (6b) sobre la salida. */
    toolName?: string;
    environment?: UserEnvironment;
    /** `arguments`: `kind` de la herramienta y fuentes de la tarea, como los arma producción (`callRunner`); completan el pre-chequeo. */
    precheck?: {
      kind: "read" | "write";
      sources: PrecheckSources;
    };
    /** `args_review`: la llamada se revisa con el umbral estricto de producción (se calcula al materializar el caso). */
    reviewStrict?: boolean;
    origin?: { id: string; commit?: string };
  };
}

// ───────────────────────── Expect y Output por etapa ─────────────────────────

/**
 * Respuesta esperada de una pregunta **adicional** de una decisión (la define el caso o la agrega una variante).
 * `choice` para `choice`; `yes` para `noul`; `score`/`minScore`/`maxScore`/`minUpperMass` para `score`.
 * Se evalúa por clave de pregunta, sin pisar las demás.
 */
export interface AnswerExpect {
  choice?: string;
  yes?: boolean;
  /** `choice`: probabilidad de la opción esperada. `noul`: probabilidad de "sí" (solo con `yes: true`). `score`: probabilidad del nivel exacto `score`. */
  minProbability?: number;
  /** `score`: nivel esperado exacto (`0..niveles-1`, comparando el nivel más cercano). */
  score?: number;
  /** `score`: valor esperado mínimo de `score` (en `[0, niveles - 1]`). */
  minScore?: number;
  /** `score`: valor esperado máximo de `score` (en `[0, niveles - 1]`). */
  maxScore?: number;
  /** `score`: masa mínima en la mitad superior de niveles (`upperLevelsMass`). */
  minUpperMass?: number;
  /** `noul`: umbral personalizado para considerar la respuesta como `"yes"` (default: el de la etapa o `NOUL_APPROVE`). */
  threshold?: number;
}
export type AnswerExpects = Record<string, AnswerExpect>;

// d0 (primera consulta de la tarea reactiva: charla, una acción o varias; `src/core/engine/firstQuery.ts`)
export interface D0Expect {
  expectedKind: "chat" | "single" | "multi";
  /** Probabilidad mínima de `chat` (casos de charla: el umbral de producción es 0,7). */
  minChatProbability?: number;
  /** Probabilidad máxima de `chat` (casos que NO son charla pero se parecen: no deben acercarse al umbral). */
  maxChatProbability?: number;
  answers?: AnswerExpects;
}
export interface D0Output {
  /** Lo que decide el código con los umbrales de producción (`firstQueryKind`). */
  kind: "chat" | "single" | "multi";
  /** Probabilidades de la pregunta `kind`. */
  probabilities: Record<string, number>;
  /** Probabilidad de "sí" de la pregunta `multi`. */
  multi: number;
}

// route
export interface RouteExpect {
  expectedRoute: string;
  minProbability?: number;
  answers?: AnswerExpects;
}
export interface RouteOutput {
  route: string;
  probabilities?: Record<string, number>;
}

// tool_choice
export interface ToolChoiceExpect {
  expectedTool: string;
  minProbability?: number;
  answers?: AnswerExpects;
}
export interface ToolChoiceOutput {
  selected: string;
  probabilities?: Record<string, number>;
}

// args_review
export interface ArgsReviewExpect {
  expectedReview: "approved" | "args_invalid" | "info_missing";
  minProbability?: number;
  answers?: AnswerExpects;
}
export interface ArgsReviewOutput {
  review: string;
  probabilities?: Record<string, number>;
}

// result_verification
export interface ResultVerificationExpect {
  expectedOk: boolean;
  expectedCumple: boolean;
  minOkProb?: number;
  minCumpleProb?: number;
  answers?: AnswerExpects;
}
export interface ResultVerificationOutput {
  ok: boolean;
  cumple: boolean;
  okProbability: number;
  cumpleProbability: number;
}

// fragment_judge (juez de fragmentos de `web_search`)
export interface FragmentJudgeExpect {
  /** Un valor por fragmento, en orden: ¿responde el fragmento la pregunta? (probabilidad >= `JUDGE_FOUND`, como el estado `found` de producción). */
  expectedRelevant: boolean[];
  /** Probabilidad mínima de "sí" en los fragmentos esperados como relevantes. */
  minProbability?: number;
  answers?: AnswerExpects;
}
export interface FragmentJudgeOutput {
  /** Probabilidad de "sí" de cada fragmento, en el orden enviado. */
  probabilities: number[];
  /** `probabilities[i] >= JUDGE_FOUND`. */
  relevant: boolean[];
}

// d5 (cierre de tarea reactiva: completa vs falta trabajo; `src/core/engine/completion.ts`)
export interface D5Expect {
  expectedComplete: boolean;
  /** Probabilidad mínima de "sí" cuando `expectedComplete: true` (el umbral de producción es `COMPLETION_APPROVE` = 0.75). */
  minProbability?: number;
  /** Probabilidad máxima de "sí" cuando `expectedComplete: false`. */
  maxProbability?: number;
  answers?: AnswerExpects;
}
export interface D5Output {
  complete: boolean;
  probability: number;
}

// recovery (qué hacer cuando falla el paso de un ítem de la lista reactiva; `src/core/contracts.ts`, todavía no integrada en el motor)
export interface RecoveryExpect {
  expectedAction: "close" | "rewrite_item" | "replan";
  /** Probabilidad mínima de la acción esperada. */
  minProbability?: number;
  /** Preguntas secundarias; `independent` (`noul`) mide la dependencia de los ítems de atrás. */
  answers?: AnswerExpects;
}
export interface RecoveryOutput {
  action: "close" | "rewrite_item" | "replan";
  /** Probabilidades de la pregunta `action`. */
  probabilities: Record<string, number>;
}

// continuation (hilo: ¿el pedido nuevo depende de la tarea anterior? `src/core/engine/thread.ts`)
export interface ContinuationExpect {
  expectedFollows: boolean;
  minProbability?: number;
  maxProbability?: number;
  answers?: AnswerExpects;
}
export interface ContinuationOutput {
  follows: boolean;
  probability: number;
}

// requirements (libro de requisitos: `types`, `reads`, `deliverable`; `src/core/engine/task/requirements.ts`)
export interface RequirementsExpect {
  /** Subconsulta `types` (`t0..tN`): tipo de trabajo por requisito (`info` | `act`). */
  expectedTypes?: Array<"info" | "act">;
  /** Subconsulta `reads` (`g0..gN`): ¿las lecturas traen información real de cada requisito? */
  expectedGathered?: boolean[];
  /** Subconsulta `deliverable` (`d0..dN`): ¿el entregable cubre cada requisito (`upperLevelsMass >= THRESHOLDS.requirements.delivered`)? */
  expectedDelivered?: boolean[];
  minProbability?: number;
  maxProbability?: number;
  answers?: AnswerExpects;
}
export interface RequirementsOutput {
  part: "types" | "reads" | "deliverable";
  /** `types`: etiqueta elegida y P(info) por requisito; `reads`: bool y P(true); `deliverable`: upperMass >= threshold y upperMass. */
  values: boolean[];
  choices?: Array<"info" | "act">;
  probabilities: number[];
}

// dependencies (dependencias entre ítems tras fallo: `src/core/engine/task/dependencies.ts`)
export interface DependenciesExpect {
  expectedDependent: boolean[];
  minProbability?: number;
  maxProbability?: number;
  answers?: AnswerExpects;
}
export interface DependenciesOutput {
  probabilities: number[];
  dependent: boolean[];
}

// read_selection (elección de lecturas relevantes: `src/core/engine/call/readSelection.ts`)
export interface ReadSelectionExpect {
  expectedRelevant: boolean[];
  minProbability?: number;
  maxProbability?: number;
  answers?: AnswerExpects;
}
export interface ReadSelectionOutput {
  probabilities: number[];
  relevant: boolean[];
}

// list_coverage (cobertura de la primera lista de pendientes: `src/core/engine/task/listCoverage.ts`)
export interface ListCoverageExpect {
  expectedCovers: boolean;
  minProbability?: number;
  maxProbability?: number;
  answers?: AnswerExpects;
}
export interface ListCoverageOutput {
  covers: boolean;
  probability: number;
}

// plan
export interface PlanStep {
  goal: string;
  suggested_mcp: string;
  expected_outcome: string;
}
export interface PlanOutput {
  steps: PlanStep[];
}
export interface PlanExpect {
  minSteps?: number;
  maxSteps?: number;
  allowedRoutes?: string[];
  requiredRoutes?: string[];
  firstRoute?: string;
  requiredKeywordsInGoal?: string[];
  forbiddenKeywordsInGoal?: string[];
  /** Replan por fallo: no repetir metas ya falladas. */
  forbiddenRepeatedGoals?: string[];
  /** Replan por fallo: no repetir efectos o mutaciones ya ejecutadas. */
  forbiddenExecutedEffects?: string[];
  /** Replan por feedback: incorporar instrucciones o términos clave del usuario. */
  mustReflectFeedback?: string[];
}

// arguments
export interface ArgumentsOutput {
  args: Record<string, unknown>;
}
export interface ArgumentsExpect {
  requiredFields?: string[];
  exactFieldValues?: Record<string, unknown>;
  forbiddenHardcodedValues?: string[];
}

// final
export interface FinalOutput {
  response: string;
}
export interface FinalExpect {
  mustContainFacts?: string[];
  mustMentionEffects?: string[];
  forbiddenHallucinations?: string[];
}

// question
export interface QuestionOutput {
  question: string;
}
export interface QuestionExpect {
  maxChars?: number;
  mustContainKeywords?: string[];
  forbiddenKeywords?: string[];
  singleQuestionOnly?: boolean;
}

// pending (lista de pendientes del reactivo)
export interface PendingOutput {
  pending: string[];
}
export interface PendingExpect {
  /** `true`: la lista debe venir vacía (nada por hacer); `false`: debe tener al menos un pendiente. */
  expectEmpty?: boolean;
  maxItems?: number;
  /** Palabras que debe contener el primer pendiente (la instrucción del paso). */
  requiredKeywordsInFirst?: string[];
  /** Palabras que no puede contener ningún pendiente (por ejemplo, un comando o herramienta inventados). */
  forbiddenKeywords?: string[];
}

export type StageExpect =
  | D0Expect
  | RouteExpect
  | ToolChoiceExpect
  | ArgsReviewExpect
  | ResultVerificationExpect
  | FragmentJudgeExpect
  | D5Expect
  | RecoveryExpect
  | ContinuationExpect
  | RequirementsExpect
  | DependenciesExpect
  | ReadSelectionExpect
  | ListCoverageExpect
  | PlanExpect
  | ArgumentsExpect
  | FinalExpect
  | QuestionExpect
  | PendingExpect;

// ───────────────────────── Variantes ─────────────────────────

/**
 * Una variante es un archivo `variants/<nombre>.ts` con prompts ENTEROS (ver `VariantPrompts`). No hay ediciones sobre el prompt de
 * producción ni composición de variantes: el texto que se prueba es el que está escrito en el archivo.
 */
/**
 * Qué cambia una variante respecto de producción.
 * - `prompt`: solo textos (instrucciones, descripciones de opciones, `SYSTEM`). Las preguntas y las opciones de las etapas de decisión son las del
 *   backend, en su orden: el eval lo comprueba contra el request de `prod` y un desvío es error de carga. Es comparable contra `prod`.
 * - `structure`: puede cambiar todo (preguntas, opciones, estado, flujo). No es comparable contra `prod`: el reporte muestra sus métricas absolutas
 *   sin deltas, regresiones ni mejoras, y `--auto` no la considera.
 */
export type VariantMode = "prompt" | "structure";
export const VARIANT_MODES: readonly VariantMode[] = ["prompt", "structure"];

/** Respuesta cruda por pregunta producida por `parseAnswers(rawOutput)`. */
export interface ParsedAnswer {
  choice?: string;
  probabilities?: Record<string, number>;
  noul?: number;
  score?: number;
}

/** Mapa de salida canónica por cada etapa de decisión (`resolve[stage]`). */
export interface StageOutputMap {
  d0: D0Output;
  route: RouteOutput;
  tool_choice: ToolChoiceOutput;
  args_review: ArgsReviewOutput;
  result_verification: ResultVerificationOutput;
  fragment_judge: FragmentJudgeOutput;
  d5: D5Output;
  recovery: RecoveryOutput;
  continuation: ContinuationOutput;
  requirements: RequirementsOutput;
  dependencies: DependenciesOutput;
  read_selection: ReadSelectionOutput;
  list_coverage: ListCoverageOutput;
}

export type DecisionResolver<TOut = unknown> = (
  answers: Record<string, ParsedAnswer>,
  sentReq: DecisionRequest,
  fc: Case,
) => TOut;

export interface Variant {
  /** Debe coincidir con el nombre del archivo. */
  name: string;
  /** Qué clase de experimento es; obligatorio (ver `VariantMode`). */
  mode: VariantMode;
  /** Vistas generativas completas (`PROMPTS.<vista>`) y constructores de decisión completos (`DECISION_PROMPTS.<constructor>`). */
  prompts?: VariantPrompts;
  /**
   * Solo en `mode: "structure"`: mapea las respuestas crudas del modelo (`parseAnswers(rawOutput)`)
   * al output canónico de la etapa de decisión. Si no se define, usa el `parseOutput` estándar.
   */
  resolve?: Partial<{ [K in DecisionStage]: DecisionResolver<StageOutputMap[K]> }>;
  /**
   * Fuerza si la variante es comparable contra `prod` en reportes, deltas y `--min-pass-rate`.
   * Sin definir: `true` en `prompt` y también en `structure` cuando produce salida canónica vía `resolve` para todas las etapas de decisión modificadas.
   */
  comparable?: boolean;
}

// ───────────────────────── Resultados ─────────────────────────

/** Valores de `--thinking`. */
/** `off` (por defecto): ninguna etapa generativa piensa. `prod`: el `thinking` de cada caso (como producción). `both`: cada caso con y sin thinking. */
export type ThinkingMode = "prod" | "on" | "off" | "both";

/**
 * Resultado de UNA pregunta de una decisión. Se registra una entrada por cada pregunta enviada, indexada por su
 * clave: las respuestas y métricas de varias preguntas en el mismo request conviven sin pisarse.
 */
export interface QuestionResult {
  type: "choice" | "noul" | "score";
  /** main = alimenta la salida canónica de la etapa; extra = pregunta adicional (caso o variante). */
  role: "main" | "extra";
  /** `choice`: opción elegida. `noul`: "yes" o "no" (`yes` si la probabilidad es `>= NOUL_APPROVE`, 0.6 en producción; `ok` de verificación usa `OK_APPROVE`, 0.3). `score`: nivel redondeado ("0".."n-1"). null = sin respuesta válida. */
  answer: string | null;
  /** Valor `noul` en [0,1] (probabilidad de "sí"). */
  noul?: number;
  /** Valor `score` en `[0, niveles - 1]`. */
  score?: number;
  /** Masa en la mitad superior de niveles (`upperLevelsMass`). */
  upperMass?: number;
  probabilities?: Record<string, number>;
  /** Respuesta esperada ("yes"/"no" en `noul`, nivel en `score`); null si el caso no fija expectativa exacta. */
  expected: string | null;
  /** null = sin expectativa. Sin respuesta válida con expectativa cuenta como false. */
  correct: boolean | null;
  /** Por qué no hay respuesta válida. Afecta solo a esta pregunta. */
  error?: string;
}

export interface RunRecord {
  schemaVersion: typeof SCHEMA_VERSION;
  dataset: string;
  caseId: string;
  stage: StageName;
  /** Clave con la que se agrupa la etapa en los scores (ver `--thinking`). */
  stageKey: string;
  /** 1..repeat. */
  iteration: number;
  variant: string;
  /** Modelo que respondió (generativo o de decisión). */
  model: string;
  passed: boolean;
  isRaw?: boolean;
  prodShortcut?: boolean;
  /** raw = isRaw, o prodShortcut sin --include-shortcut. */
  bucket: "canonical" | "raw";
  errors: string[];
  warnings: string[];
  metrics: Record<string, boolean>;
  measurements: Record<string, number | string>;
  predictedLabel?: string | null;
  expectedLabel?: string | null;
  probabilities?: Record<string, number> | null;
  rawScore?: number | null;
  /** Decisión: una entrada por pregunta enviada, por clave. */
  questions?: Record<string, QuestionResult>;
  /** Parámetros del último intento enviado (como `rawInput`). Con reintento difieren de los del primer request. */
  requestParams?: {
    temperature?: number;
    thinking?: boolean;
    maxTokens?: number;
    timeoutMs?: number;
  };
  /**
   * sha256 (16 hex) del PRIMER request ya transformado: identifica el prompt del caso y no cambia si el modelo necesitó un
   * reintento generativo.
   */
  requestHash: string;
  /** Body del último intento enviado, el que produjo `rawOutput`. Con reintento generativo lleva la nota de error y los parámetros de reintento. */
  rawInput: unknown;
  rawOutput: string;
  parsedOutput?: unknown;
  durationMs: number;
  tokens?: {
    prompt?: number;
    completion?: number;
    total?: number;
  };
  /** Decisión: tokens estimados (caracteres/3). */
  tokensEstimated?: boolean;
  finishReason?: string;
  timestamp: string;
}

export interface RunMeta {
  schemaVersion: typeof SCHEMA_VERSION;
  runId: string;
  timestamp: string;
  /** Modelo generativo. */
  model: string;
  /** Modelo de decisión. */
  decisionModel: string;
  url: string;
  decisionUrl: string;
  variantHash: string;
  datasetPath: string;
  datasetHash: string;
  stages: StageName[];
  /**
   * Filtros de la corrida. `datasetHash` es el del archivo completo: sin esto no se sabe qué subconjunto corrió. Vacío o
   * null = sin ese filtro.
   */
  filters: { tags: string[]; ids: string[]; limit: number | null };
  /** Casos que corrió la celda y hash de sus ids ordenados: mismo hash = mismos casos. */
  cases: { count: number; hash: string };
  /** Fecha (`TODAY`) y hash de la configuración de etapas con que se armaron los prompts por escenario. */
  promptEnv: { date: string; stageConfigHash: string };
  repeat: number;
  gitCommit?: string;
  gitDirty?: boolean;
  params: {
    timeoutMs?: number;
    concurrency: number;
    thinking: ThinkingMode;
    client: "real" | "mock" | "oracle";
    includeShortcut: boolean;
    label?: string;
  };
}

// ───────────────────────── Graders ─────────────────────────

export interface GraderContext {
  rawOutput: string;
  finishReason?: string;
  durationMs: number;
}

export interface GraderCollector {
  /** Falla el caso si `ok=false`. */
  check(key: string, ok: boolean, errorMessage: string): boolean;
  /** Solo warning. */
  soft(key: string, ok: boolean, warningMessage: string): boolean;
  measure(key: string, value: number | string): void;
}

export interface Grader<TOutput, TExpect> {
  name: string;
  grade(
    output: TOutput | undefined,
    expect: TExpect,
    ctx: GraderContext,
    collector: GraderCollector,
  ): void;
}

// ───────────────────────── Scoring ─────────────────────────

export interface CaseScoreSummary {
  caseId: string;
  stage: StageName;
  runsCount: number;
  passCount: number;
  passRate: number;
  /** Varianza muestral de pases binarios entre repeticiones. null cuando runsCount=1. */
  variance: number | null;
  /** true si el caso pasó en TODAS las repeticiones (pass^k). */
  passAll: boolean;
  avgDurationMs: number;
}

/** Métricas de una clase de una pregunta, una-contra-resto. FP = se predijo la clase y no era; FN = era y no se predijo. */
export interface ClassScore {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
}

export interface QuestionScore {
  /** Runs con expectativa para esta pregunta (denominador de accuracy). */
  graded: number;
  correct: number;
  accuracy: number;
  /** Runs graduados sin respuesta válida (cuentan como error). */
  unanswered: number;
  role: "main" | "extra";
  /** esperado → predicho. */
  confusionMatrix: Record<string, Record<string, number>>;
  /** Por clase. En `noul` la clase positiva es "yes". */
  perClass: Record<string, ClassScore>;
}

/** Cruce de dos preguntas del mismo request: en cuántos runs acertó cada una. */
export interface QuestionCross {
  a: string;
  b: string;
  runs: number;
  bothCorrect: number;
  onlyA: number;
  onlyB: number;
  bothWrong: number;
}

export interface StageScoreSummary {
  stageKey: string;
  totalRuns: number;
  passedRuns: number;
  passRate: number;
  /** Fracción de casos con passAll=true (consistencia entre repeticiones). */
  passAllRate: number;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  /** Llamadas completadas detrás de avg/p50/p95. Con 0, esas latencias valen 0 pero no significan "0ms": no hay dato. */
  latencySamples: number;
  /** Aciertos de etiqueta sobre las decisiones con respuesta (no incluye llamadas fallidas ni casos sin etiqueta esperada). */
  accuracy?: number;
  confusionMatrix?: Record<string, Record<string, number>>;
  /** Solo en etapas con 2 o más preguntas evaluadas: métricas por pregunta y cruces entre ellas. */
  questions?: Record<string, QuestionScore>;
  questionCross?: QuestionCross[];
  /** Runs canónicos cuya llamada al cliente falló (red/timeout/HTTP). Cuentan como falla en passRate pero no en latencias. */
  clientFailedRuns?: number;
  /** Runs del bucket raw (excluidos del passRate canónico). */
  rawTotalRuns: number;
  rawPassedRuns: number;
  rawPassRate: number;
  cases: CaseScoreSummary[];
}

export interface GlobalScoreSummary {
  schemaVersion: typeof SCHEMA_VERSION;
  totalRuns: number;
  passedRuns: number;
  passRate: number;
  /** Fracción de casos con passAll=true (consistencia global). */
  passAllRate: number;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  /** Ver `StageScoreSummary.latencySamples`. Ojo: p50/p95 globales mezclan etapas de decisión y generativas. */
  latencySamples: number;
  /** Runs canónicos con llamada fallida (ver `StageScoreSummary.clientFailedRuns`). */
  clientFailedRuns?: number;
  rawTotalRuns: number;
  rawPassedRuns: number;
  rawPassRate: number;
  /** Indexado por `stageKey`. */
  stages: Record<string, StageScoreSummary>;
}