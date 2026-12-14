/**
 * Contrato HTTP/SSE entre la UI y el backend JARVIS (/api/jarvis/*).
 * Totalmente desacoplado de src/core.
 */

export type ExecutionMode = "reactive" | "deliberative";

export type TaskState = "running" | "completed" | "partial" | "failed" | "cancelled";

export type StopReason =
  | "max_steps"
  | "no_alternatives"
  | "user_cancelled"
  | "unrecoverable"
  | "restart";

export interface TaskInfo {
  id: string;
  mode: ExecutionMode;
  request: string;
  state: TaskState;
  stopReason?: StopReason | null;
  startedAt: string | number;
}

export type StepState = "running" | "completed" | "failed";

export interface StepDto {
  id: string;
  at: string | number;
  instruction: string;
  /** Ítem del plan que intenta el paso (null en tareas anteriores al plan). */
  itemId?: string | null;
  state: StepState;
}

export type PlanItemState = "pending" | "running" | "done" | "failed" | "replaced" | "dropped";

/** Ítem del plan de la tarea (`plan` del contexto, v3). */
export interface PlanItemDto {
  id: string;
  at: number;
  goal: string;
  origin: { by: "initial" | "literal" | "rewrite" | "missing" | "template" | "user" | "note"; of: string | null; rule: string | null };
  kind: "gather" | "act" | "produce" | null;
  deps: string[] | null;
  state: PlanItemState;
  order: number;
  dropReason: "user_removed" | "gave_up" | "blocked_by_failed" | "replanned" | null;
}

export type CallStatus =
  | "ok"
  | "no_data"
  | "not_found"
  | "tool_error"
  | "exception"
  | "interrupted"
  | "waiting_input"
  | "denied"
  | "args_invalid"
  | "loop_blocked"
  | "user_rejected"
  | "tool_rejected"
  | "info_missing"
  | string;

export type VerdictReason =
  | "no_usable_data"
  | "not_accomplished"
  | "no_finding";

export interface CallDto {
  id: string;
  stepId: string;
  at: string | number;
  route: string;
  tool: string;
  kind: "read" | "write";
  args: Record<string, unknown> | null;
  sig: string | null;
  status: CallStatus;
  verdict: "approved" | "rejected" | null;
  reason?: VerdictReason | string | null;
  summary?: string | null;
  ref?: string | null;
  /** Taint (doc de rediseño 08): de dónde viene lo que devolvió. */
  taint?: { integrity: "user" | "system" | "local" | "external"; confidentiality: "private" | "public"; from: string } | null;
  /** Valores de sus argumentos que salieron solo de fuentes externas, o datos privados que salieron a internet. */
  argTaint?: { external: { value: string; origins: string[] }[]; private: { value: string; origins: string[] }[] } | null;
  /** Entrada del diario de deshacer (doc 07); null si no hay nada que deshacer. */
  undo?: string | null;
}

export interface ErrorDto {
  id: string;
  stepId: string;
  at: string | number;
  kind: "service_unavailable";
}

export interface FactEntry {
  value: unknown;
  stepId: string;
  at: string | number;
}

export interface RefDto {
  id: string;
  stepId: string;
  at: string | number;
  label: string;
  size: number;
  where: string;
}

export interface RecalledDto {
  id: string;
  at: string | number;
  stepId: string | null;
  source: "user_memory" | "thread" | "environment" | "session";
  key: string;
  value: string;
  from: string | null;
}

export interface TaskResult {
  text: string;
  origin: "model" | "fallback";
}

/** Lista de pendientes que la tarea muestra para revisar antes del primer paso (modo deliberativo). */
export interface WaitingList {
  kind: "list";
  request: {
    id: string;
    items: string[];
  };
}

export type ApprovalTier = "green" | "yellow" | "red";

interface ApprovalBlacklistInfo {
  id: string;
  level: "blocked" | "sensitive";
}

export interface WaitingApproval {
  kind: "approval";
  request: {
    id: string;
    provider: string;
    tool: string;
    capability: string;
    reason: string;
    args: Record<string, unknown>;
    /** Si es verdadero se ofrece «Aprobar siempre en esta tarea» (nunca para lo obligatorio de Guard). */
    canRemember?: boolean;
    tier?: ApprovalTier;
    blacklist?: ApprovalBlacklistInfo;
  };
}

export type QuestionSource = "model" | "process" | "engine";

export interface WaitingQuestion {
  kind: "question";
  question: {
    id: string;
    stepId: string;
    question: string;
    source: QuestionSource;
    pid?: string;
  };
}

export type Waiting = WaitingList | WaitingApproval | WaitingQuestion;

interface ModelPauseDto {
  since: number;
  model: string;
}

export interface TaskDto {
  /** 2: tareas anteriores al plan (sin `plan`). */
  v: 2 | 3;
  n: number;
  task: TaskInfo;
  steps: StepDto[];
  calls: CallDto[];
  errors: ErrorDto[];
  facts: Record<string, FactEntry>;
  refs: RefDto[];
  recalled: RecalledDto[];
  /** Ausente en tareas anteriores al plan. */
  plan?: PlanItemDto[];
  result: TaskResult | null;
  waiting: Waiting | null;
  paused: ModelPauseDto | null;
}

export interface TaskSummary {
  id: string;
  state: TaskState;
  mode: ExecutionMode;
  request: string;
  stopReason?: StopReason | null;
  startedAt: number | string;
  n?: number;
  waiting?: Waiting["kind"] | null;
}

export interface ProviderToolDto {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export type UnavailableServers = Record<string, { reason: string; since: number }>;

export interface OkResponse {
  ok?: boolean;
}

export interface InitiateTaskResponse {
  task: TaskDto;
}

/** A dónde fue un mensaje (`POST /message`, doc 05). */
export type MessageRouteDto = "new_task" | "answer" | "correction" | "status" | "chat" | "queued" | "clarify";

/** Lo que contesta la sesión a un mensaje: la tarea que lanzó o tocó, un texto (estado, charla, cola, nota) o una duda con botones. */
export interface MessageReplyDto {
  route: MessageRouteDto;
  taskId?: string;
  reply?: string;
  clarify?: { id: string; question: string };
  pending?: PendingOfferDto;
}

/** La oferta de seguir una tarea cortada por un reinicio. */
export interface ResumeOfferDto {
  id: string;
  taskId: string;
  request: string;
  mode: ExecutionMode;
  done: string[];
  remaining: string[];
  uncertain: string | null;
}

/** Una oferta de guardar (doc 06): un hecho para la memoria o una tarea como rutina. */
export type PendingOfferDto =
  | { kind: "memory"; id: string; key: string; value: string; origin: "explicit" | "answer" | "correction"; taskId: string | null }
  | { kind: "routine"; id: string; taskId: string; request: string; items: string[] };

export interface MemoryFactDto {
  key: string;
  value: string;
  origin?: "explicit" | "answer" | "correction" | "manual";
  createdAt?: number;
  lastUsedAt?: number;
}

export interface RoutineDto {
  name: string;
  triggers: string[];
  items: string[];
  createdAt: number;
}

export interface SessionDto {
  id: string;
  active: string | null;
  offer: ResumeOfferDto | null;
  pending: PendingOfferDto[];
}

export interface StateResponse {
  task: TaskDto | null;
  tasks: TaskSummary[];
  discoveredTools: Record<string, ProviderToolDto[]>;
  unavailableServers: UnavailableServers;
}

export interface DiscoveryResponse {
  tools: Record<string, ProviderToolDto[]>;
  unavailableServers?: UnavailableServers;
  error?: string;
}

interface SseSnapshot {
  type: "snapshot";
  task: TaskDto | null;
  tasks: TaskSummary[];
  discoveredTools: Record<string, ProviderToolDto[]>;
  unavailableServers: UnavailableServers;
}

interface SseCreated {
  type: "created";
  taskId: string;
  n: number;
  summary: TaskSummary;
}

export interface SseChangeOp {
  op: "add" | "update" | "set" | "finish";
  target: string;
  value: unknown;
}

interface SseChange {
  type: "change";
  taskId: string;
  n: number;
  at: number | string;
  ops: SseChangeOp[];
}

interface SseWaiting {
  type: "waiting";
  taskId: string;
  waiting: Waiting | null;
}

interface SsePaused {
  type: "paused";
  taskId: string;
  paused: ModelPauseDto | null;
}

/** Eventos de la sesión (doc 05): una tarea que lanzó (también desde la cola), la oferta de seguir tras un reinicio, un turno de la conversación. */
export interface SseSessionTask {
  type: "session_task";
  taskId: string;
  channel: string;
}
export interface SseSessionOffer {
  type: "session_offer";
  offer: ResumeOfferDto | null;
}
export interface SseSessionTurn {
  type: "session_turn";
}
export interface SseSessionPending {
  type: "session_pending";
  offer: PendingOfferDto | null;
  done?: string;
}

export type SseMessage = SseSnapshot | SseCreated | SseChange | SseWaiting | SsePaused | SseSessionTask | SseSessionOffer | SseSessionTurn | SseSessionPending;

// Tipos de configuración para SettingsModal
export interface StdioServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface QwenMaxTokens {
  arguments: number;
  final: number;
}

export interface BlacklistEntry {
  tool: string;
  pattern?: string;
  reason: string;
  level?: "blocked" | "sensitive";
}

export interface UserEnvironment {
  platform: "windows" | "macos" | "linux";
  home: string;
  desktop?: string;
  documents?: string;
  downloads?: string;
  now: string;
  timeZone: string;
}

export interface EngineLimits {
  maxSteps: number;
  maxEscalations: number;
  maxCallsPerStep: number;
  maxAttemptsPerStep: number;
  maxUserRejectionsPerStep: number;
  maxDeniedPerStep: number;
  maxQuestionsPerStep: number;
  maxProcessPromptsPerStep: number;
}

export interface JarvisConfig {
  qwenUrl: string;
  qwenModel: string;
  thinking: boolean;
  qwenNumCtx: number;
  qwenMaxTokens: QwenMaxTokens;
  modelKeepAlive?: string;
  qwenTimeoutMs: number;
  qwenThinkingTimeoutMs: number;
  decisionUrl: string;
  decisionModel: string;
  decisionMaxContext: number;
  decisionTimeoutMs: number;
  modelUnavailablePauseMaxMs?: number;
  allowedDirectories: string[];
  freeSearchMcp: StdioServerConfig;
  providerTimeoutMs: number;
  toolTimeoutsMs?: Record<string, number>;
  modelTimeoutsMs?: Record<string, number>;
  runCommandDefaultWaitSec?: number;
  runCommandMaxWaitSec?: number;
  webJudgeTimeoutMs?: number;
  sseKeepAliveMs?: number;
  shutdownDrainMs?: number;
  traceEnabled: boolean;
  traceDir: string;
  refsDir?: string;
  retentionDays?: number;
  logRetentionDays?: number;
  retentionMaxMb?: number;
  blacklist?: BlacklistEntry[];
  autoMode?: boolean;
  webSearchUseJudge?: boolean;
  claudeCodeEnabled?: boolean;
  claudeCodePermission?: "read" | "edit" | "full";
  claudeCodeNetwork?: boolean;
  claudeCodeMaxMinutes?: number;
  claudeCodeWorkdir?: string;
  claudeCodeModel?: string;
  voiceEnabled?: boolean;
  telegramVoice?: boolean;
  telegramEnabled?: boolean;
  /** Solo lectura (`GET /config`): hay token y chat de Telegram en el entorno, o sea que el bot puede arrancar. */
  telegramAvailable?: boolean;
  voiceUrl?: string;
  voiceName?: string;
}

export type ConfigPatch = Partial<
  Omit<JarvisConfig, "freeSearchMcp" | "qwenMaxTokens">
> & {
  freeSearchMcp?: Partial<StdioServerConfig>;
  qwenMaxTokens?: Partial<QwenMaxTokens>;
};
