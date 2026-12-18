/**
 * Vistas por consumidor: objetos estructurados, de solo lectura y deterministas. No contienen texto de
 * prompt ni recortes de caracteres: eso lo hacen los renderizadores (`src/core/render/`), que además sanean.
 * Lo único que traen de texto fijo son las frases por `status` y por `reason` (`messages.ts`).
 */

import type {
  CallKind,
  CallStatus,
  CallVerdict,
  JsonObject,
  RecalledSource,
  StepState,
  StopReason,
  TaskState,
  VerdictReason,
} from "../types.ts";
// ───────────────────────── Opciones ─────────────────────────

/** Tamaños de las ventanas recientes con 0, 1 y 2 o más escalaciones (`BUDGET.recentWindows`). */
export interface WindowOptions {
  readonly recentWindows: readonly number[];
}

export interface PendingViewOptions extends WindowOptions {
  /** PARAM: lo que el usuario pidió cambiar de la lista que se le mostró para revisar (todavía no está en el contexto); `null` si no hay. */
  readonly feedback: string | null;
}

export interface RecalledFilterOptions {
  /** Fuentes visibles en esta vista (si se omite, todas las registradas). */
  readonly sources?: readonly RecalledSource[];
  /** Tope de entradas por fuente (se conservan las más recientes de cada fuente, manteniendo el orden). */
  readonly maxBySource?: Readonly<Partial<Record<RecalledSource, number>>>;
}

export interface FinalViewOptions {
  /** Lecturas completas que muestra la vista (`BUDGET.caps.lastReads`). */
  readonly lastReads: number;
  /** Llamadas de `evidence` (`BUDGET.caps.evidence`). */
  readonly evidence: number;
  /** Política de selección de aportes `recalled` para esta vista. */
  readonly recalled?: RecalledFilterOptions;
}

export interface RouteViewOptions extends WindowOptions {
  /** Decisión 2: la ruta elegida; los intentos se filtran a ella. Sin valor (Decisión 1) no se filtra. */
  readonly route?: string;
}

export interface ReviewViewOptions extends WindowOptions {
  /** Últimas lecturas aprobadas que muestra la vista (`BUDGET.caps.lastReads`): no depende de las escalaciones. */
  readonly lastReads: number;
  /** Si se indica, las lecturas que muestra la vista son estas (por id, en orden cronológico) en lugar de las últimas `lastReads`: las elige `engine/call/readSelection.ts`. */
  readonly readIds?: readonly string[];
}

export interface ArgsViewOptions extends ReviewViewOptions {
  /** Herramienta para la que se generan los argumentos: con ella la vista incluye `lastError`. */
  readonly tool?: string;
  /** Política de selección de aportes `recalled` para esta vista. */
  readonly recalled?: RecalledFilterOptions;
}

// ───────────────────────── Piezas ─────────────────────────

export interface StepView {
  readonly id: string;
  readonly state: StepState;
  /** Qué hace el paso: el ítem de la lista de pendientes que cumple. */
  readonly instruction: string;
}

export interface CallView {
  readonly id: string;
  readonly stepId: string;
  readonly route: string;
  readonly tool: string;
  readonly kind: CallKind;
  readonly status: CallStatus;
  readonly verdict: CallVerdict | null;
  readonly reason: VerdictReason | null;
  /** Fallo de llamada: `status` distinto de `ok` o `verdict = rejected`. */
  readonly failed: boolean;
  /** `args` de la llamada; solo donde la vista muestra lo que se quiso ejecutar (si no, `null`). */
  readonly args: JsonObject | null;
  readonly summary: string | null;
}

/**
 * Una llamada con la instrucción del paso al que pertenece: lo que se pidió (el ítem de la lista, con las palabras que el modelo de pendientes le dio) y lo que se hizo para
 * cumplirlo.
 */
export interface StepCallView {
  readonly instruction: string;
  readonly call: CallView;
}

/** Un efecto o posible efecto es una llamada `write`; se muestra siempre con sus `args`. */
export type EffectView = CallView;

/** Lo que se averiguó de un ítem `gather` (hecho `finding_<itemId>`). */
export interface FindingView {
  readonly goal: string;
  readonly finding: string;
}

export interface FactView {
  readonly key: string;
  readonly value: string;
  readonly stepId: string;
  readonly at: number;
}

/** Entrada del usuario: respuesta a una pregunta o instrucción al rechazar una mutación. */
export interface UserInputView {
  readonly kind: "answer" | "rejection";
  readonly stepId: string;
  readonly text: string;
}

export interface RecalledView {
  readonly id: string;
  readonly at: number;
  readonly stepId: string | null;
  readonly source: RecalledSource;
  readonly key: string;
  readonly value: string;
  readonly from: string | null;
}

// ───────────────────────── Vistas ─────────────────────────

/**
 * `forRoute`: Decisión 1 y Decisión 2. Las llamadas van como línea `L` (sin `args` ni `summary`), salvo `lastResult`
 * y el último intento no aprobado, que llevan su resumen. Una llamada aparece una sola vez: `lastResult` no se repite en `done`.
 */
export interface RouteView {
  /** La solicitud del usuario. El paso (primer pendiente) puede haber perdido lo que el usuario dijo sobre dónde o cómo hacerlo ("en la terminal", un comando). */
  readonly request: string;
  /** El paso actual. */
  readonly step: StepView | null;
  /** La última llamada aprobada que no es efecto. */
  readonly lastResult: CallView | null;
  /** Llamadas hechas (aprobadas), sin `lastResult`. */
  readonly done: readonly CallView[];
  /** Intentos no aprobados del paso actual, ventana por escalaciones. */
  readonly attempts: readonly CallView[];
  readonly userInput: readonly UserInputView[];
  /** Hechos de entorno (hoy, `process`). */
  readonly env: readonly FactView[];
}

/**
 * `forArgs`. Una llamada aparece una sola vez: `effects` > `lastReads` > `done` > `stepFailures`; las
 * refs ya mostradas en otra sección no se repiten en `refs`.
 */
export interface ArgsView {
  /** La solicitud completa del usuario. El primer pendiente puede perder lo que dijo sobre dónde o cómo hacerlo («ejecutá en la terminal: …», una ruta). */
  readonly request: string;
  /** Los hallazgos de los ítems `gather`, en el orden del plan. */
  readonly findings: readonly FindingView[];
  /** Llamadas aprobadas como línea `L`, sin las que ya muestran `effects` o `lastReads`. */
  readonly done: readonly CallView[];
  /** El paso actual. */
  readonly step: StepView | null;
  /** Últimas lecturas aprobadas, con sus `args`, resumen y ref. */
  readonly lastReads: readonly CallView[];
  /** Fallos del paso actual (ventana por escalaciones). */
  readonly stepFailures: readonly CallView[];
  /**
   * El último intento ejecutado de la misma herramienta (de cualquier paso) que falló, con sus `args` y su resultado: lo que el
   * generador no debe repetir. `null` sin `options.tool`, si una llamada posterior de esa herramienta quedó aprobada o si ese
   * intento ya aparece en `stepFailures`.
   */
  readonly lastError: CallView | null;
  readonly userInput: readonly UserInputView[];
  readonly env: readonly FactView[];
  /** Aportes de memoria y continuidad visibles en esta vista (`recalled`). */
  readonly recalled: readonly RecalledView[];
  /** Todos, con sus `args` y sin recorte. */
  readonly effects: readonly EffectView[];
}

/**
 * `forReview`: Decisión 3. Lo mismo que vio LLM 2 (`forArgs`) sin `request`, `lastError`, `effects` ni `recalled`: las refs
 * sin resolver y el anti-loop se resuelven antes, de forma determinista, y la seguridad de una escritura es del Guard y de
 * la confirmación del usuario. El candidato (ruta, herramienta, descripción y `args`) es un parámetro: lo pasa el motor, no
 * vive en el contexto.
 */
export type ReviewView = Omit<ArgsView, "request" | "lastError" | "effects" | "recalled">;

/**
 * `forVerify`: Decisión 4. El criterio (la instrucción del paso), la llamada evaluada (con `args`, resumen y ref), lo hecho
 * y la entrada del usuario, que precisa el criterio. No lleva efectos del paso: la llamada evaluada ya muestra su propio efecto.
 */
export interface VerifyView {
  /** Instrucción del paso: contra ella se juzga la llamada. */
  readonly criterion: string;
  readonly call: CallView;
  /** Llamadas aprobadas como línea `L`. */
  readonly done: readonly CallView[];
  /** Llamadas aprobadas anteriores a la evaluada, completas (args y resumen), en orden. Sin tope: lo aplica el adaptador. */
  readonly previous: readonly CallView[];
  readonly userInput: readonly UserInputView[];
}

/**
 * `forAsk`: LLM 4, la pregunta de `ask_user`. Lo ya preguntado y respondido (`userInput`: no repetir), la última
 * llamada no aprobada del paso (por qué falta información) y la última lectura con datos (de ahí salen las opciones).
 */
export interface AskView {
  readonly request: string;
  /** El paso actual. */
  readonly step: StepView | null;
  readonly userInput: readonly UserInputView[];
  /** Última llamada no aprobada del paso, con `args` y resumen; `null` si no hay. */
  readonly rejectedCall: CallView | null;
  /** Última lectura aprobada con datos; `null` si no hay. */
  readonly lastRead: CallView | null;
}

/**
 * `forPending`: la lista de pendientes. La solicitud, la lista anterior, lo hecho (aprobadas, con `args` y
 * resumen), los últimos intentos no aprobados (ventana por escalaciones, con su razón) y la entrada del usuario.
 */
export interface PendingView {
  readonly request: string;
  /** Los hallazgos de los ítems `gather`, en el orden del plan. */
  readonly findings: readonly FindingView[];
  /** Lista de pendientes de la vuelta anterior; vacía en la primera. */
  readonly previous: readonly string[];
  /** Llamadas hechas (aprobadas), cada una con la instrucción del paso que cumplió. */
  readonly done: readonly StepCallView[];
  /** Intentos no aprobados desde la última llamada aprobada (ventana por escalaciones), cada uno con la instrucción de su paso. */
  readonly attempts: readonly StepCallView[];
  readonly userInput: readonly UserInputView[];
  /** Lo que el usuario pidió cambiar de la lista que se le mostró; `null` si no hay. */
  readonly feedback: string | null;
  readonly env: readonly FactView[];
}

/** Estado de la tarea y su motivo de detención. */
export interface TaskView {
  readonly state: TaskState;
  readonly stopReason: StopReason | null;
}

/**
 * `forFinal`: LLM 3, respuesta final. Una llamada aparece una sola vez: efectos y posibles efectos > lecturas >
 * `evidence`. `evidence`: aprobadas primero (con resumen), luego las más recientes (líneas `L`).
 */
export interface FinalView {
  readonly request: string;
  /** Los hallazgos de los ítems `gather`, en el orden del plan. */
  readonly findings: readonly FindingView[];
  /** Lo que el plan dejó para decirle, ofrecerle o preguntarle al usuario en la respuesta (ítems `dropped` por `to_answer`), en el orden del plan. */
  readonly toTell: readonly string[];
  readonly task: TaskView;
  /** Las últimas lecturas con datos, completas. */
  readonly lastReads: readonly CallView[];
  readonly evidence: readonly CallView[];
  readonly userInput: readonly UserInputView[];
  readonly env: readonly FactView[];
  /** Aportes de memoria y continuidad visibles en esta vista (`recalled`). */
  readonly recalled: readonly RecalledView[];
  readonly effects: readonly EffectView[];
  readonly possibleEffects: readonly EffectView[];
}

/** `forFallback`: respuesta de respaldo sin modelo, también la usada en `cancelled`. Sin reserva ni tope. */
export interface FallbackView {
  readonly task: TaskView;
  /** Últimas llamadas que no son efectos, de cualquier veredicto (ventana por escalaciones), como líneas `L`. */
  readonly lastActions: readonly CallView[];
  readonly env: readonly FactView[];
  readonly effects: readonly EffectView[];
  readonly possibleEffects: readonly EffectView[];
}

/** `ctx.view.<vista>(...)`. */
export interface ContextViews {
  forRoute(options: RouteViewOptions): RouteView;
  forArgs(options: ArgsViewOptions): ArgsView;
  forReview(options: ReviewViewOptions): ReviewView;
  forAsk(): AskView;
  /** `previous`: la lista de pendientes anterior (la guarda el motor, no el contexto). */
  forPending(previous: readonly string[], options: PendingViewOptions): PendingView;
  /** `callId`: la llamada evaluada. */
  forVerify(callId: string): VerifyView;
  forFinal(options: FinalViewOptions): FinalView;
  forFallback(options: WindowOptions): FallbackView;
}