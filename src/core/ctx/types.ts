/**
 * Esquema y vocabularios del contexto.
 * Solo tipos y constantes de vocabulario: sin lógica.
 */

export const CONTEXT_VERSION = 3 as const;

// ───────────────────────── Vocabularios ─────────────────────────

/** `reactive`: la tarea corre desde el primer paso. `deliberative`: antes del primer paso el usuario revisa la lista de pendientes (la edita o pide cambios al modelo). */
export const TASK_MODES = ["reactive", "deliberative"] as const;
export type TaskMode = (typeof TASK_MODES)[number];

export const TASK_STATES = ["running", "completed", "partial", "failed", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** Estados terminales: los cuatro últimos de `task.state`. */
export const TERMINAL_TASK_STATES = ["completed", "partial", "failed", "cancelled"] as const;
export type TerminalTaskState = (typeof TERMINAL_TASK_STATES)[number];

export const STOP_REASONS = [
  "max_steps",
  "no_alternatives",
  "user_cancelled",
  "unrecoverable",
  "restart",
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

export const STEP_STATES = ["running", "completed", "failed"] as const;
export type StepState = (typeof STEP_STATES)[number];

export const CALL_KINDS = ["read", "write"] as const;
export type CallKind = (typeof CALL_KINDS)[number];

/**
 * Llamadas ejecutadas: llegaron a despacharse a la herramienta. `waiting_input`: el proceso que lanzó sigue vivo y pide una respuesta del usuario; no se verifica
 * (no hay resultado que juzgar) y el bucle de paso se la pregunta al usuario.
 */
export const EXECUTED_CALL_STATUSES = ["ok", "no_data", "not_found", "tool_error", "exception", "interrupted", "waiting_input"] as const;

/** Llamadas no ejecutadas, sin `denied`, que tiene dos orígenes. */
export const NOT_EXECUTED_CALL_STATUSES = [
  "args_invalid",
  "loop_blocked",
  "user_rejected",
  "tool_rejected",
  "info_missing",
] as const;

export const CALL_STATUSES = [...EXECUTED_CALL_STATUSES, ...NOT_EXECUTED_CALL_STATUSES, "denied"] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

/** Estados cuyo resultado se verifica: toda llamada ejecutada salvo `interrupted` y `waiting_input`, y nunca `denied`. */
export const VERIFIABLE_CALL_STATUSES = ["ok", "no_data", "not_found", "tool_error", "exception"] as const;

export const CALL_VERDICTS = ["approved", "rejected"] as const;
export type CallVerdict = (typeof CALL_VERDICTS)[number];

/**
 * Razones de rechazo del verificador (5.3, lista cerrada en 10.1). El contexto guarda solo la clave; el mensaje fijo de
 * cada razón lo arman las vistas. Si se dan ambas, gana `no_usable_data`.
 */
export const VERDICT_REASONS = ["no_usable_data", "not_accomplished", "no_finding"] as const;
export type VerdictReason = (typeof VERDICT_REASONS)[number];

export const ERROR_KINDS = ["service_unavailable"] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

export const RESULT_ORIGINS = ["model", "fallback"] as const;
export type ResultOrigin = (typeof RESULT_ORIGINS)[number];

/** Tipo de un ítem del plan: `gather` obtiene información; `act` cambia algo en la PC. `null` hasta clasificarlo (o si la clasificación falló). */
export const ITEM_KINDS = ["gather", "act", "produce"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/**
 * Estado de un ítem del plan. `pending` espera su turno; `running` tiene un paso en curso; `done` se cumplió; `failed` su último paso falló y espera
 * reescritura; `replaced` lo reemplazó una reescritura (ítems con `origin.by = "rewrite"` y `of` = su id); `dropped` se abandonó (con `dropReason`).
 */
export const ITEM_STATES = ["pending", "running", "done", "failed", "replaced", "dropped"] as const;
export type ItemState = (typeof ITEM_STATES)[number];

/** Por qué se abandonó un ítem: el usuario lo quitó, no se pudo hacer (reescritura vacía) o dependía de uno abandonado. */
export const DROP_REASONS = ["user_removed", "gave_up", "blocked_by_failed", "replanned", "to_answer"] as const;
export type DropReason = (typeof DROP_REASONS)[number];

/** De dónde salió un ítem. `initial`: la primera lista; `literal`: la solicitud tal cual (una acción); `rewrite`: reescritura del ítem `of`; `missing`: lo que faltaba al vaciarse; `template`: lo agregó el código (`rule`); `user`: edición del usuario; `note`: replanteo de lo pendiente por una nota del usuario (buzón). */
export const ITEM_ORIGINS = ["initial", "literal", "rewrite", "missing", "template", "user", "note"] as const;
export type ItemOriginKind = (typeof ITEM_ORIGINS)[number];

// ───────────────────────── Taint (doc de rediseño 08) ─────────────────────────

/** ¿Quién escribió un dato? Del más al menos confiable como origen de una acción. */
export const INTEGRITIES = ["user", "system", "local", "external"] as const;
export type Integrity = (typeof INTEGRITIES)[number];

/** ¿Puede salir de la PC? */
export const CONFIDENTIALITIES = ["private", "public"] as const;
export type Confidentiality = (typeof CONFIDENTIALITIES)[number];

/** Etiqueta de lo que devolvió una llamada. `from`: por qué tiene esa etiqueta (`catalog`, `downloads`, `zone_identifier`, `uncataloged`). */
export interface OutputTaint {
  integrity: Integrity;
  confidentiality: Confidentiality;
  from: string;
}

/** Un valor saliente de los argumentos y de qué llamadas sale (`origins`: ids de llamada, o `request`, `answer`…). */
export interface TaintedValue {
  value: string;
  origins: string[];
}

/** Proveniencia de los argumentos de una llamada: valores que solo aparecen en fuentes externas, y datos privados leídos que salen a internet. */
export interface ArgTaint {
  external: TaintedValue[];
  private: TaintedValue[];
}

// ───────────────────────── JSON plano ─────────────────────────

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** `user_memory`: hechos que escribió el usuario; `thread`: la tarea anterior; `environment`: datos de la PC que el modelo no puede saber (hoy, el usuario de Windows). */
export const RECALLED_SOURCES = ["user_memory", "thread", "environment", "session"] as const;
export type RecalledSource = (typeof RECALLED_SOURCES)[number];

// ───────────────────────── Secciones con id ─────────────────────────

export const SECTION_NAMES = ["steps", "calls", "errors", "refs", "recalled", "plan"] as const;
export type SectionName = (typeof SECTION_NAMES)[number];

// ───────────────────────── Elementos (5) ─────────────────────────

export interface TaskInfo {
  id: string;
  mode: TaskMode;
  /** Solicitud original. */
  request: string;
  state: TaskState;
  /** Solo en partial, failed y cancelled. */
  stopReason: StopReason | null;
  startedAt: number;
}

export interface Step {
  id: string;
  at: number;
  /** Ítem de la lista de pendientes que cumple el paso. */
  instruction: string;
  /** Id del ítem del plan que intenta el paso; null en pasos sin plan (logs anteriores a la v3). */
  itemId: string | null;
  state: StepState;
}

export interface ItemOrigin {
  by: ItemOriginKind;
  /** Solo en `rewrite`: el id del ítem reescrito. */
  of: string | null;
  /** Solo en `template`: la regla del código que lo agregó. */
  rule: string | null;
}

/** Ítem del plan de la tarea (doc de rediseño 01 §3.1). `goal` no cambia nunca: reescribir es crear un ítem nuevo. */
export interface PlanItem {
  id: string;
  at: number;
  goal: string;
  origin: ItemOrigin;
  kind: ItemKind | null;
  /** Ids de los ítems que necesita; null = no calculado. */
  deps: string[] | null;
  state: ItemState;
  /** Posición en la cola; la cambia el código (reescritura). */
  order: number;
  /** Solo con `dropped`. */
  dropReason: DropReason | null;
}

export interface Call {
  id: string;
  stepId: string;
  at: number;
  route: string;
  tool: string;
  kind: CallKind;
  /** Como los propuso el modelo, refs sin resolver, strings recortados. */
  args: JsonObject | null;
  /** Huella de los argumentos ya resueltos; null si no hubo args resueltos. */
  sig: string | null;
  status: CallStatus;
  /** null al crearse; se actualiza tras la verificación. */
  verdict: CallVerdict | null;
  /** Causa del rechazo; solo con `rejected`. */
  reason: VerdictReason | null;
  /** Tope `summaryMax`; sin modelo. */
  summary: string | null;
  /** Id de una ref; solo si el resumen no contiene el resultado completo. */
  ref: string | null;
  /** Etiqueta de lo que devolvió (doc 08); null en llamadas anteriores al taint o que no pasaron por la autorización. */
  taint: OutputTaint | null;
  /** Proveniencia de sus argumentos; null si no se calculó o no hubo nada que marcar. */
  argTaint: ArgTaint | null;
  /** Id de la entrada del diario de deshacer (doc 07, `j…`); null si no hay nada que deshacer. */
  undo: string | null;
}

export interface ErrorEntry {
  id: string;
  stepId: string;
  at: number;
  kind: ErrorKind;
}

export interface Fact {
  /** null = retirado. */
  value: string | null;
  stepId: string;
  at: number;
}

export interface Ref {
  id: string;
  stepId: string;
  at: number;
  label: string;
  /** Tamaño en caracteres. */
  size: number;
  /** Ruta absoluta del archivo con el resultado crudo; el contexto no la interpreta. */
  where: string;
}

export interface RecalledEntry {
  id: string;
  at: number;
  /** Paso en curso cuando se incorporó; null al iniciar la tarea. */
  stepId: string | null;
  source: RecalledSource;
  key: string;
  value: string;
  /** Auditoría: id de la tarea de origen (hilo), o null. */
  from: string | null;
}

export interface ResultEntry {
  text: string;
  origin: ResultOrigin;
}

export interface ContextData {
  v: typeof CONTEXT_VERSION;
  task: TaskInfo;
  steps: Step[];
  calls: Call[];
  errors: ErrorEntry[];
  facts: { [key: string]: Fact };
  refs: Ref[];
  recalled: RecalledEntry[];
  plan: PlanItem[];
  result: ResultEntry | null;
}

// ───────────────────────── Entradas de `add` (6) ─────────────────────────
// `add` completa id, at, verdict, reason y el state inicial: quien ejecuta no los escribe.

export interface StepInput {
  instruction: string;
  /** Opcional en la entrada (logs anteriores a la v3); se guarda null si falta. */
  itemId?: string | null;
}

export interface PlanItemInput {
  goal: string;
  origin: ItemOrigin;
  order: number;
  kind?: ItemKind | null;
}

/** Campos mutables de un ítem del plan. `goal` y `origin` no lo son. */
export interface PlanItemPatch {
  state?: ItemState;
  kind?: ItemKind | null;
  deps?: string[] | null;
  order?: number;
  dropReason?: DropReason | null;
}

export interface CallInput {
  stepId: string;
  route: string;
  tool: string;
  kind: CallKind;
  args: JsonObject | null;
  sig: string | null;
  status: CallStatus;
  summary: string | null;
  ref: string | null;
  taint?: OutputTaint | null;
  argTaint?: ArgTaint | null;
  undo?: string | null;
}

export interface ErrorInput {
  stepId: string;
  kind: ErrorKind;
}

export interface RefInput {
  stepId: string;
  label: string;
  size: number;
  where: string;
}

export interface RecalledInput {
  stepId: string | null;
  source: RecalledSource;
  key: string;
  value: string;
  from: string | null;
}

// ───────────────────────── Operaciones (6) ─────────────────────────

export interface StepPatch {
  state: StepState;
}

/** `verdict` y `reason` se actualizan juntos. */
export interface CallPatch {
  verdict: CallVerdict;
  reason: VerdictReason | null;
}

export interface FactInput {
  value: string | null;
  stepId: string;
}

export interface FinishValue {
  state: TerminalTaskState;
  stopReason: StopReason | null;
}

export type FactTarget = `facts.${string}`;

export type Op =
  | { op: "add"; target: "steps"; value: StepInput }
  | { op: "add"; target: "calls"; value: CallInput }
  | { op: "add"; target: "errors"; value: ErrorInput }
  | { op: "add"; target: "refs"; value: RefInput }
  | { op: "add"; target: "recalled"; value: RecalledInput }
  | { op: "add"; target: "plan"; value: PlanItemInput }
  | { op: "update"; target: string; value: StepPatch | CallPatch | PlanItemPatch }
  | { op: "set"; target: FactTarget; value: FactInput }
  | { op: "set"; target: "result"; value: ResultEntry }
  | { op: "finish"; target: "task"; value: FinishValue };

/** Operación ya normalizada, tal como viaja en el evento `change` (con `id` y `at` asignados). */
export type NormalizedOp =
  | { op: "add"; target: "steps"; value: Step }
  | { op: "add"; target: "calls"; value: Call }
  | { op: "add"; target: "errors"; value: ErrorEntry }
  | { op: "add"; target: "refs"; value: Ref }
  | { op: "add"; target: "recalled"; value: RecalledEntry }
  | { op: "add"; target: "plan"; value: PlanItem }
  | { op: "update"; target: string; value: StepPatch | CallPatch | PlanItemPatch }
  | { op: "set"; target: FactTarget; value: Fact }
  | { op: "set"; target: "result"; value: ResultEntry }
  | { op: "finish"; target: "task"; value: FinishValue };

/** Opaco para el contexto y categórico (sin prosa). */
export type ChangeMeta = Readonly<Record<string, string | number | boolean | null>>;

export interface ChangeEvent {
  /** Contador interno de `apply`; consecutivo. */
  n: number;
  at: number;
  /** Operaciones normalizadas y congeladas (`Object.freeze` profundo): los suscriptores solo leen. */
  ops: readonly Readonly<NormalizedOp>[];
  meta: ChangeMeta | null;
}

export interface ApplyResult {
  n: number;
  /** Ids creados por el lote, en el orden de las operaciones `add`. */
  ids: string[];
}

/**
 * Topes numéricos que `apply` valida (regla 7). El contexto no tiene valores propios: quien lo crea
 * se los pasa ya resueltos.
 */
export interface ContextLimits {
  /** Largo máximo de `summary`. */
  summaryMax: number;
  /** `ARGS_MAX`: largo máximo de cualquier string de `args`; se calcula desde el catálogo de herramientas. */
  argsStringMax: number;
  /** Largo máximo del valor de un hecho. */
  factValueMax: number;
  /** Profundidad máxima de un valor JSON (`args`): niveles de contenedores contando la raíz. */
  jsonMaxDepth: number;
  /** Largo máximo de `recalled.key`. */
  recalledKeyMax?: number;
  /** Largo máximo de `recalled.value` para `user_memory`. */
  recalledValueMax?: number;
  /** Largo máximo de `recalled.value` para `thread`. */
  threadValueMax?: number;
}

export interface ApplyRecord {
  readonly n: number;
  readonly at: number;
  readonly ops: readonly Op[];
  readonly meta: ChangeMeta | null;
}

export interface ContextOptions extends ContextLimits {
  /** Reloj inyectable: devuelve la marca de tiempo de cada `apply`. */
  now: () => number;
  /** Hook síncrono por lote validado, antes de confirmar en memoria (para persistencia del log). */
  onApply?: (record: ApplyRecord) => void;
  /** Se invoca si un suscriptor falla; el cambio no se revierte. */
  onListenerError?: (error: unknown) => void;
}

export interface CurrentView {
  /** Paso `running`, si hay. */
  step: Readonly<Step> | null;
  /** Último elemento de `calls`. */
  lastCall: Readonly<Call> | null;
}

/** Cualquier elemento que devuelve `ctx.get`. */
export type ContextElement = Step | Call | ErrorEntry | Ref | RecalledEntry | PlanItem | Fact;

/** Elementos devueltos por `get` y `find`. */
export type ElementOf<S extends SectionName> = S extends "steps"
  ? Step
  : S extends "calls"
  ? Call
  : S extends "errors"
  ? ErrorEntry
  : S extends "refs"
  ? Ref
  : S extends "plan"
  ? PlanItem
  : RecalledEntry;