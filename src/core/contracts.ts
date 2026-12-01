/**
 * JARVIS Core — Contratos del motor.
 *
 * Interfaces mínimas, sin implementaciones ni composición: el descubrimiento de herramientas, las decisiones (ruta,
 * herramienta, revisión de argumentos y verificación) y el modelo generativo (argumentos, pregunta, plan y respuesta final,
 * todos desde las vistas del contexto). Los motores (`models/`) los implementan y `engine/` los consume; ninguno de los
 * dos lados importa del otro. La composición (`createEngineServices`) vive en `engine/shared/services.ts`.
 */

import type { UserEnvironment } from "./environment.ts";
import type { FirstQueryKind } from "./types/firstQuery.ts";
import type { DiskView } from "./types/disk.ts";
import type { MemoryProvider } from "../memory/index.ts";
import type { ToolProvider } from "./tools/provider.ts";
import type { TaskEndOutcome } from "./tools/provider.ts";
import type { Blacklist } from "./policy/blacklist.ts";
import type { ProtectedPaths } from "./policy/guard.ts";
import type { RefVault } from "./refs/refVault.ts";
import type { VerdictReason } from "./ctx/index.ts";
import type { ArgumentsGenerationResult } from "./types/arguments.ts";
import type { ProviderTool } from "./types/provider.ts";
import type { TimeSpan } from "./types/audit.ts";
import type { ExecutableRoute } from "./types/routes.ts";
import type { cleanInputSchema } from "./utils.ts";
import type { CaptureSink } from "./trace/sink.ts";

// ───────────────────────── Descubrimiento de herramientas ─────────────────────────

export interface IProviderRegistry {
  getProvider(name: string): ToolProvider | undefined;
  getDiscoveredTools(serverName: string, forceRefresh?: boolean): Promise<ProviderTool[]>;
  getUnavailableServers(): Record<string, { reason: string; since: number }>;
  validateToolExists(serverName: string, toolName: string): Promise<boolean>;
  /** Avisa a los proveedores que terminó una tarea, para que cierren lo que dejó corriendo (los procesos de `run_command`). */
  notifyTaskEnd?(taskId: string, outcome: TaskEndOutcome): Promise<void>;
}

// ───────────────────────── Decision: ruta y herramienta ─────────────────────────

/** Lo que Decision devolvió, para la traza y el depurado. */
export interface DecisionTrace {
  readonly probabilities: Record<string, number>;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

/** Decisión 1: ruta de la siguiente acción. `shortcut`: había una sola opción y no se consultó al modelo. */
export type RouteDecision = DecisionTrace & { readonly action: "route"; readonly route: ExecutableRoute; readonly shortcut?: boolean };

/** Decisión 2: herramienta dentro de la ruta elegida. `shortcut`: había una sola opción y no se consultó al modelo. */
export type ToolDecision = DecisionTrace & { readonly action: "tool"; readonly tool: ProviderTool; readonly shortcut?: boolean };

/** Intento no aprobado tal como lo ve Decision: marca la ruta o la herramienta cuyo último intento falló. */
export interface DecisionAttempt {
  readonly route: string;
  readonly tool: string;
  /** Fallo de llamada. */
  readonly failed: boolean;
  /** Línea `L` ya saneada y recortada. */
  readonly text: string;
}

/**
 * Lo que Decisión 1 y 2 reciben de `forRoute`, ya saneado y recortado a los topes de `BUDGET.caps`: una línea por llamada y
 * por entrada del usuario.
 */
export interface DecisionFrame {
  /** Paso actual. */
  readonly step: string | null;
  /** Última llamada aprobada que no es efecto, con su resumen. */
  readonly lastResult: string | null;
  /** Llamadas hechas (aprobadas). */
  readonly done: readonly string[];
  readonly attempts: readonly DecisionAttempt[];
  readonly userInput: readonly string[];
  readonly env: readonly string[];
}

export interface RouteDecisionInput extends DecisionFrame {
  /** Rutas con alguna herramienta usable: son las opciones de ruta. */
  readonly routes: readonly ExecutableRoute[];
  /** La solicitud del usuario, ya saneada y recortada. Solo la usa Decisión 1. */
  readonly request: string;
}

export interface ToolDecisionInput extends DecisionFrame {
  /**
   * La solicitud del usuario, saneada y recortada como la de Decisión 1. El prompt de producción de Decisión 2 NO la usa
   * (ve solo el paso): está para las variantes del eval que prueban la línea `Request:`.
   */
  readonly request?: string;
  /** Ruta elegida; los intentos del marco ya están filtrados a ella. */
  readonly route: ExecutableRoute;
  /** Herramientas usables de la ruta, ya filtradas. */
  readonly tools: ProviderTool[];
}

/** Resultado de la revisión de argumentos: aprobar o el escenario del rechazo (se refleja en el `status` de la llamada). */
/** Resultados de la revisión. No hay `tool_rejected`: la herramienta la elige Decisión 2, y una herramienta equivocada la atrapa la verificación. */
export const ARGS_REVIEWS = ["approved", "args_invalid", "info_missing"] as const;
export type ArgsReview = (typeof ARGS_REVIEWS)[number];

/** Llamada candidata de Decisión 3 (parámetro de la vista, ≤ `caps.candidate`): ya saneada y recortada. */
export interface ReviewCandidate {
  readonly route: string;
  readonly tool: string;
  /** Descripción de la herramienta en el catálogo. */
  readonly description: string;
  /** Schema limpio de la herramienta (JSON en una línea): los tipos y requeridos contra los que se contrastan los `args`. */
  readonly schema: string;
  /** `args` tal como los propuso el modelo (refs sin resolver, strings recortados), en una línea. */
  readonly args: string;
}

/**
 * Lo que Decisión 3 recibe de `forReview`, ya saneado y recortado a los topes de `BUDGET.caps`: una línea por llamada, por
 * paso y por entrada del usuario; cada lectura es un bloque de varias líneas.
 */
export interface ReviewDecisionInput {
  readonly candidate: ReviewCandidate;
  /** Paso actual. */
  readonly step: string | null;
  readonly stepFailures: readonly string[];
  readonly userInput: readonly string[];
}

export type ReviewDecision = DecisionTrace & { readonly review: ArgsReview };

/**
 * Lo que Decisión 4 recibe de `forVerify`, ya saneado y recortado a los topes de `BUDGET.caps`. El criterio es el del paso.
 */
export interface VerifyDecisionInput {
  readonly criterion: string;
  /** La llamada evaluada: cabecera, `args`, resumen y ref, en varias líneas. */
  readonly call: string;
  /** Llamadas hechas (aprobadas). */
  readonly done: readonly string[];
  readonly userInput: readonly string[];
  /** Llamadas aprobadas previas a la evaluada, ya renderizadas como texto, la más reciente al final. */
  readonly recent: readonly string[];
  /** La solicitud completa del usuario. Solo cuando el ítem verificado es el último; `null` o ausente en el resto. */
  readonly request?: string | null;
  /** Preguntas que el código ya respondió (`engine/call/postcondition.ts`): no se le hacen al modelo y su valor entra al veredicto. */
  readonly known?: Partial<Readonly<Record<VerifyCheckKey, number>>>;
}

/**
 * Preguntas `noul` de la verificación (Decisión 4), en orden de precedencia: la primera que no se aprueba da la `reason` del
 * rechazo. El texto de cada una está en `DECISION_PROMPTS` (`VERIFY_QUESTIONS`, tipado contra esta tabla); la regla que las
 * combina es `verdictOf` (`engine/call/verify.ts`).
 */
export const VERIFY_CHECKS = [
  { key: "ok", reason: "no_usable_data" },
  { key: "cumple", reason: "not_accomplished" },
] as const satisfies readonly { readonly key: string; readonly reason: VerdictReason }[];
export type VerifyCheckKey = (typeof VERIFY_CHECKS)[number]["key"];

/** Decisión 4: la probabilidad de la afirmativa de cada pregunta de `VERIFY_CHECKS`, sin umbral aplicado. */
export type VerifyDecision = Omit<DecisionTrace, "probabilities"> & { readonly answers: Readonly<Record<VerifyCheckKey, number>> };

/**
 * Decisión 5: lo que recibe la consulta de cierre. Es el texto de `renderPending` con la lista vacía (REQUEST, STATE, USER, DONE completo y FAIL): la misma vista que hoy
 * recibe el LLM al confirmar que no falta nada, pero la responde el modelo de decisión con una sola pregunta.
 */
export interface CompletionDecisionInput {
  readonly view: string;
}

/** Clave de la pregunta `noul` de Decisión 5. */
export const COMPLETION_KEY = "request_complete";

/** Decisión 5: probabilidad de que la solicitud completa ya esté cumplida con lo hecho, sin umbral aplicado: el cierre es de `confirmCompletion` (`engine/task/completion.ts`). */
export type CompletionDecision = Omit<DecisionTrace, "probabilities"> & { readonly requestComplete: number };

/**
 * Libro de requisitos (cierre de la tarea): los requisitos de la solicitud fijados al empezar (la primera lista de pendientes) y la evidencia contra la que se pregunta,
 * separada porque cada pregunta lleva solo la suya (el servidor repite el estado por cada pregunta, y un texto con lo que no hace falta confunde a un modelo chico):
 * `reads` (lo que trajeron las lecturas) y `deliverable` (el estado del archivo escrito en la tarea, o `null` si no hay).
 */
export interface RequirementsDecisionInput {
  readonly requirements: readonly string[];
  readonly request: string;
  readonly reads: string;
  readonly deliverable: string | null;
}

/** Lo que dice el modelo de un requisito, sin umbral: `info` = probabilidad de que pida buscar información; `gathered` = probabilidad de que las lecturas la traigan; `delivered` = masa de los niveles altos del `score` del entregable (`null` sin entregable). */
export interface RequirementVerdict {
  readonly info: number;
  readonly gathered: number;
  readonly delivered: number | null;
}

export type RequirementsDecision = Omit<DecisionTrace, "probabilities"> & { readonly items: readonly RequirementVerdict[] };

/**
 * Dependencias entre ítems de la lista: tras un ítem fallido, cuáles de los que quedan detrás necesitan su resultado. `blocked` es el ítem fallido e `items` los
 * que siguen; `request` es la solicitud (contexto de la pregunta).
 */
export interface DependencyDecisionInput {
  readonly request: string;
  readonly blocked: string;
  readonly items: readonly string[];
}

/** `dependent[i]` es la probabilidad de que `items[i]` necesite el resultado del ítem fallido; sin umbral: lo aplica `engine/task/dependencies.ts`. */
export type DependencyDecision = Omit<DecisionTrace, "probabilities"> & { readonly dependent: readonly number[] };

/**
 * Elección de lecturas: cuáles de las lecturas hechas sirven a un paso. `task` es la instrucción del paso y `reads` las lecturas candidatas, cada una con su
 * etiqueta (`c5 web_search {...}`) y el comienzo de su resultado.
 */
export interface ReadSelectionInput {
  readonly task: string;
  readonly reads: readonly { readonly label: string; readonly text: string }[];
}

/** `relevance[i]` es la probabilidad de que `reads[i]` traiga información que el paso necesita; sin umbral: lo aplica `engine/call/readSelection.ts`. */
export type ReadSelectionDecision = Omit<DecisionTrace, "probabilities"> & { readonly relevance: readonly number[] };

/**
 * Cobertura de la primera lista: si la lista de pendientes que armó el modelo cubre todo lo que pide la solicitud. El modelo generativo a veces junta varias
 * partes en un ítem y pierde una («crea un md y recopila la información» quedó como «crear un md con información»).
 */
export interface CoverageDecisionInput {
  readonly request: string;
  readonly list: readonly string[];
}

/** `covers` es la probabilidad de que la lista cubra la solicitud; sin umbral: por ahora solo se registra (`engine/task/listCoverage.ts`). */
export type CoverageDecision = Omit<DecisionTrace, "probabilities"> & { readonly covers: number };

/** La tarea anterior para el hilo (`engine/task/thread.ts`): su pedido y el comienzo de su respuesta. */
export interface PreviousTask {
  readonly request: string;
  readonly answer: string;
}

/** Continuación: ¿el pedido nuevo depende de la tarea anterior? */
export interface ContinuationInput {
  readonly previous: PreviousTask;
  readonly request: string;
}
export type ContinuationDecision = Omit<DecisionTrace, "probabilities"> & { readonly follows: number };

/** D0: la solicitud con la que empieza una tarea. */
export interface FirstQueryInput {
  readonly request: string;
}

/** D0: charla, una acción o varias. `kind` lo decide el código con los umbrales de `types/firstQuery.ts`; `probabilities` son las de la pregunta `kind` y `multi` la de "sí". */
export type FirstQueryDecision = Omit<DecisionTrace, "probabilities"> & {
  readonly kind: FirstQueryKind;
  readonly probabilities: Record<string, number>;
  readonly multi: number;
};

export interface IActionDecision {
  chooseRoute(input: RouteDecisionInput, signal?: AbortSignal): Promise<RouteDecision>;
  chooseTool(input: ToolDecisionInput, signal?: AbortSignal): Promise<ToolDecision>;
  /** Decisión 3: revisa la llamada candidata. Corre en cada intento, después de las comprobaciones deterministas. */
  reviewArgs(input: ReviewDecisionInput, signal?: AbortSignal): Promise<ReviewDecision>;
  /** Decisión 4: verifica el resultado de una llamada ejecutada (las preguntas de `VERIFY_CHECKS`). */
  verifyResult(input: VerifyDecisionInput, signal?: AbortSignal): Promise<VerifyDecision>;
  /** Decisión 5: con la lista de pendientes vacía, ¿la solicitud completa ya está cumplida? (reemplaza a la confirmación del LLM cuando responde que sí) */
  checkCompletion(input: CompletionDecisionInput, signal?: AbortSignal): Promise<CompletionDecision>;
  /** Libro de requisitos: qué requisitos de la solicitud no tienen datos o no llegaron al entregable. Opcional: una implementación sin ella deja el cierre como estaba. */
  checkRequirements?(input: RequirementsDecisionInput, signal?: AbortSignal): Promise<RequirementsDecision>;
  /** Dependencias entre ítems: tras un ítem fallido, cuáles de los de atrás necesitan su resultado. Opcional: sin ella, el fallo que el modelo "salta" cierra la tarea como antes. */
  checkDependencies?(input: DependencyDecisionInput, signal?: AbortSignal): Promise<DependencyDecision>;
  /** Elección de lecturas: cuáles de las lecturas hechas sirven a un paso. Opcional: sin ella, las vistas muestran las últimas lecturas como siempre. */
  selectReads?(input: ReadSelectionInput, signal?: AbortSignal): Promise<ReadSelectionDecision>;
  /** Cobertura de la primera lista de pendientes. Opcional. */
  checkCoverage?(input: CoverageDecisionInput, signal?: AbortSignal): Promise<CoverageDecision>;
  /**
   * D0, primera consulta de una tarea: ¿charla, una acción o varias? Opcional: una implementación sin ella deja la tarea en el flujo de siempre.
   */
  firstQuery?(input: FirstQueryInput, signal?: AbortSignal): Promise<FirstQueryDecision>;
  /** Hilo: ¿el pedido nuevo continúa la tarea anterior? Opcional: sin ella no hay hilo. */
  continuation?(input: ContinuationInput, signal?: AbortSignal): Promise<ContinuationDecision>;
}

// ───────────────────────── LLM: argumentos y pregunta ─────────────────────────

export interface ArgsFromViewInput {
  readonly tool: ProviderTool;
  readonly cleanedSchema: ReturnType<typeof cleanInputSchema>;
  readonly environment: UserEnvironment;
  /** Texto de `renderArgs(ctx.view.forArgs(...))`. */
  readonly view: string;
  /** Intentos previos de esta herramienta en este paso que no se aprobaron; sube la temperatura (`escalatedTemperature`). Por defecto 0. */
  readonly priorAttempts?: number;
}

export interface QuestionInput {
  /** Texto de `renderAsk(ctx.view.forAsk())`. */
  readonly view: string;
}

export interface QuestionGenerationResult {
  readonly question: string;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface FinalFromViewInput {
  /** Texto de `renderFinal(ctx.view.forFinal(...))`. */
  readonly view: string;
  /** La tarea anterior, si el pedido la continúa. */
  readonly thread?: PreviousTask;
}

export interface FinalGenerationResult {
  readonly response: string;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface PendingFromViewInput {
  /** Texto de `renderPending(ctx.view.forPending(...))`. */
  readonly view: string;
  /** La tarea anterior, si el pedido la continúa. */
  readonly thread?: PreviousTask;
  /** Veces que la lista salió idéntica a la del ítem fallido en esta recuperación; sube la temperatura (`escalatedTemperature`). Por defecto 0. */
  readonly priorRewrites?: number;
  /** Razonamiento breve (`reasoning_effort: low`): la lista que el usuario revisa en el modo deliberativo. Por defecto, sin thinking. */
  readonly thinking?: boolean;
}

/** Lista de pendientes ya validada (textos no vacíos): el primero es la instrucción del paso; vacía = nada por hacer. */
export interface PendingGenerationResult {
  readonly pending: readonly string[];
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface EngineLLM {
  generateArgumentsFromView(input: ArgsFromViewInput, signal?: AbortSignal): Promise<ArgumentsGenerationResult>;
  generateQuestion(input: QuestionInput, signal?: AbortSignal): Promise<QuestionGenerationResult>;
  /** Lista de pendientes, al inicio de cada vuelta. */
  generatePendingFromView(input: PendingFromViewInput, signal?: AbortSignal): Promise<PendingGenerationResult>;
  /** LLM 3: respuesta final. */
  generateFinalFromView(input: FinalFromViewInput, signal?: AbortSignal): Promise<FinalGenerationResult>;
}

// ───────────────────────── Dependencias del motor ─────────────────────────

export interface EngineDeps {
  /** Elección de ruta y herramienta (`chooseRoute`, `chooseTool`), revisión (`reviewArgs`), verificación (`verifyResult`) y cierre (`checkCompletion`). */
  readonly decision: IActionDecision;
  readonly registry: IProviderRegistry;
  readonly llm: EngineLLM;
  readonly vault: RefVault;
  /** Alcance de la regla B del Guard. */
  readonly guardScope: ProtectedPaths;
  /** Lista negra de herramientas que modifican el sistema (`policy/blacklist.ts`); puede ser estática o leerse en vivo. */
  readonly blacklist: Blacklist | (() => Blacklist);
  /** Datos de esta PC (sistema operativo y carpetas del usuario): se consultan una vez por proceso. */
  readonly environment: () => Promise<UserEnvironment>;
  /** Cómo mira el disco la verificación de escrituras (`engine/call/postcondition.ts`). Omitida = el disco real; las pruebas inyectan uno falso. */
  readonly disk?: DiskView;
  /** ¿Modo automático? (`autoMode` de la configuración, leído en cada llamada). */
  readonly autoMode: () => boolean;
  /** Config `closeByListCoverage`: con la lista cubierta y cumplida, la tarea cierra sin consultar a Decisión 5. Omitida = encendida. */
  readonly closeByListCoverage?: () => boolean;
  /** Override de plazo (ms) de una herramienta desde la configuración (`toolTimeoutsMs`); `undefined` = rige el del catálogo. */
  readonly toolTimeoutMs?: (server: string, tool: string) => number | undefined;
  /** Directorios permitidos leídos en vivo en cada llamada; vacío u omitido = sin restricción. */
  readonly allowedDirectories?: () => readonly string[];
  /** Analizador de comandos inyectable (por defecto PowerShell AST en Windows). */
  readonly analyzeCommand?: (command: string) => Promise<{
    readonly syntaxErrors: readonly string[];
    readonly commands: readonly { readonly name: string; readonly kind: string; readonly dashOptions: readonly string[] }[];
    readonly detectedPaths?: readonly string[];
    readonly unresolvablePaths?: readonly string[];
  } | null>;
  /** Proveedor de memoria externa (`src/memory`, hechos de `data/memory.json`); omitido = sin memoria. */
  readonly memoryProvider?: MemoryProvider;
  /** La tarea anterior vigente (menos de `THREAD_TTL_MS`) cuando esta tarea empezó; `null` u omitida = sin hilo. */
  readonly previousTask?: PreviousTask | null;
  /** Id de la tarea anterior (auditoría `recalled.from` para el hilo). */
  readonly previousTaskId?: string | null;
  /** Tope de pausa acumulada (ms) por consulta ante un modelo no disponible; omitido = sin pausa (0). */
  readonly modelUnavailablePauseMaxMs?: () => number;
  /** Receptor de la traza. Sin él, no se captura nada. */
  readonly sink?: CaptureSink;
}
