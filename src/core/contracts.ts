/**
 * JARVIS Core — Contratos del motor.
 *
 * Interfaces mínimas, sin implementaciones ni composición: el descubrimiento de herramientas, las decisiones (ruta,
 * herramienta, revisión de argumentos y verificación) y el modelo generativo (argumentos, pregunta, plan y respuesta final,
 * todos desde las vistas del contexto). Los motores (`models/`) los implementan y `engine/` los consume; ninguno de los
 * dos lados importa del otro. La composición (`createEngineServices`) vive en `engine/shared/services.ts`.
 */

import type { RecalledInput } from "./ctx/index.ts";
import type { UserEnvironment } from "./environment.ts";
import type { FirstQueryKind } from "./types/firstQuery.ts";
import type { DiskView } from "./types/disk.ts";
import type { MemoryProvider } from "../memory/index.ts";
import type { ToolProvider } from "./tools/provider.ts";
import type { TaskEndOutcome } from "./tools/provider.ts";
import type { Blacklist } from "./policy/blacklist.ts";
import type { ProtectedPaths } from "./policy/guard.ts";
import type { RefVault } from "./refs/refVault.ts";
import type { JournalStore } from "./journal/store.ts";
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
 * rechazo. El texto de cada una está en `DECISION_PROMPTS` (`buildResultVerification`); la regla que las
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

/** Tipo de los ítems del plan (doc de rediseño 01 §3.2): ¿cada ítem obtiene información o actúa sobre la PC? */
export interface ItemKindDecisionInput {
  readonly request: string;
  readonly items: readonly string[];
}

/** `gather[i]` es la probabilidad de que `items[i]` obtenga información (y no actúe sobre la PC); sin umbral: lo aplica el punto `item_kind`. */
export type ItemKindDecision = Omit<DecisionTrace, "probabilities"> & { readonly gather: readonly number[] };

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

/** Sesión (doc de rediseño 05 §3): ¿el mensaje responde la pregunta que la tarea le hizo al usuario? */
export interface IsAnswerInput {
  readonly question: string;
  readonly message: string;
}
export type IsAnswerDecision = Omit<DecisionTrace, "probabilities"> & { readonly answers: number };

/** A dónde va un mensaje que llega con una tarea en curso (y sin pregunta que responda). */
export const MESSAGE_ROUTES = ["correction", "status", "chat", "new_request"] as const;
export type MessageRoute = (typeof MESSAGE_ROUTES)[number];
export interface MessageRouteInput {
  /** El pedido de la tarea en curso. */
  readonly request: string;
  /** Sus ítems abiertos. */
  readonly items: readonly string[];
  readonly message: string;
}
export type MessageRouteDecision = Omit<DecisionTrace, "probabilities"> & { readonly probabilities: Readonly<Record<MessageRoute, number>> };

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
  /** Dependencias entre ítems: tras un ítem fallido, cuáles de los de atrás necesitan su resultado. Opcional: sin ella, el fallo que el modelo "salta" cierra la tarea como antes. */
  checkDependencies?(input: DependencyDecisionInput, signal?: AbortSignal): Promise<DependencyDecision>;
  /** Elección de lecturas: cuáles de las lecturas hechas sirven a un paso. Opcional: sin ella, las vistas muestran las últimas lecturas como siempre. */
  selectReads?(input: ReadSelectionInput, signal?: AbortSignal): Promise<ReadSelectionDecision>;
  /** Cobertura de la primera lista de pendientes. Opcional. */
  checkCoverage?(input: CoverageDecisionInput, signal?: AbortSignal): Promise<CoverageDecision>;
  /** Tipo de los ítems del plan (`gather` / `act`). Opcional: sin ella los ítems quedan con `kind` null. */
  classifyItems?(input: ItemKindDecisionInput, signal?: AbortSignal): Promise<ItemKindDecision>;
  /**
   * D0, primera consulta de una tarea: ¿charla, una acción o varias? Opcional: una implementación sin ella deja la tarea en el flujo de siempre.
   */
  firstQuery?(input: FirstQueryInput, signal?: AbortSignal): Promise<FirstQueryDecision>;
  /** Hilo: ¿el pedido nuevo continúa la tarea anterior? Opcional: sin ella no hay hilo. */
  continuation?(input: ContinuationInput, signal?: AbortSignal): Promise<ContinuationDecision>;
  /** Sesión: ¿el mensaje responde la pregunta abierta de la tarea? (`noul`). Opcional: sin ella, todo mensaje con una pregunta abierta es su respuesta. */
  isAnswer?(input: IsAnswerInput, signal?: AbortSignal): Promise<IsAnswerDecision>;
  /** Sesión: a dónde va un mensaje con una tarea en curso (`choice` de `MESSAGE_ROUTES`). Opcional: sin ella, el mensaje se pregunta con botones. */
  routeMessage?(input: MessageRouteInput, signal?: AbortSignal): Promise<MessageRouteDecision>;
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

/**
 * Reescritura de un ítem fallido (doc de rediseño 01 §4.2). El modelo ve solo el ítem fallido y lo que lo rodea; devuelve con qué reemplazarlo. Los ítems de atrás no
 * los toca: no están en su respuesta.
 */
export interface ReplaceFromViewInput {
  /** Texto de `renderPending(ctx.view.forPending([]))`: REQUEST, STATE, USER, DONE y FAIL. */
  readonly view: string;
  /** El ítem que falló. */
  readonly failed: string;
  /** Por qué falló, en una línea fija por causa. */
  readonly why: string;
  /** Los ítems que siguen (solo para contexto: no se cambian). */
  readonly later: readonly string[];
  readonly thread?: PreviousTask;
  /** Veces seguidas que la reescritura repitió el ítem fallido; sube la temperatura. */
  readonly priorRewrites?: number;
}

/** Ítems que reemplazan al fallido, ya validados: uno = el mismo objetivo de otra forma; varios = el objetivo partido; vacío = no se puede hacer. */
export interface ReplaceGenerationResult {
  readonly replace: readonly string[];
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

/** Extracción de un hallazgo (doc de rediseño 01 §5): la respuesta a un ítem `gather` sacada de los datos de su lectura. */
export interface FindingInput {
  /** El ítem del plan (lo que había que averiguar). */
  readonly item: string;
  /** Los datos de la lectura aprobada (resumen o resultado completo, recortado). */
  readonly data: string;
}

export interface FindingResult {
  /** La respuesta corta, copiando valores de los datos; `null` si los datos no la traen. */
  readonly finding: string | null;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

/** Replanteo de lo pendiente por una nota del usuario (buzón, doc de rediseño 05 §4). Lo hecho no se toca. */
export interface ReplanInput {
  readonly request: string;
  readonly done: readonly string[];
  readonly remaining: readonly string[];
  readonly note: string;
}

/** Charla: el mensaje y el pedido de la tarea en curso, o `null` si no hay ninguna (la respuesta a un pedido que D0 clasificó como charla). */
export interface ChatInput {
  readonly message: string;
  readonly task: string | null;
}

export interface ChatReply {
  readonly response: string;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface MemoryFactInput {
  readonly message: string;
}

/** Un par propuesto para la memoria; `null` si el mensaje no dice un hecho. Lo confirma el usuario. */
export interface MemoryFactProposal {
  readonly fact: { readonly key: string; readonly value: string } | null;
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
}

export interface ReplanResult {
  /** Los ítems que quedan, ya con la nota aplicada (vacía: la nota pide no hacer nada más). */
  readonly remaining: readonly string[];
  readonly rawInput: string;
  readonly rawOutput: string;
  readonly timing?: TimeSpan;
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
  /** Reescritura del ítem fallido (`{"replace":[...]}`). */
  generateReplaceFromView(input: ReplaceFromViewInput, signal?: AbortSignal): Promise<ReplaceGenerationResult>;
  /** LLM 3: respuesta final. */
  generateFinalFromView(input: FinalFromViewInput, signal?: AbortSignal): Promise<FinalGenerationResult>;
  /** Hallazgo de un ítem `gather` (`{"finding": "..." | null}`). Opcional: sin él, la lectura se verifica con Decisión 4 como antes. */
  extractFinding?(input: FindingInput, signal?: AbortSignal): Promise<FindingResult>;
  /** Replanteo de lo pendiente con una nota del usuario (`{"remaining":[...]}`). Opcional: sin él, la nota solo queda a la vista de los argumentos. */
  generateReplan?(input: ReplanInput, signal?: AbortSignal): Promise<ReplanResult>;
  /** Memoria (doc 06 §3): propone un par desde «acordate que…». */
  proposeMemoryFact?(input: MemoryFactInput, signal?: AbortSignal): Promise<MemoryFactProposal>;
  /** Charla (opcional: sin ella, la respuesta final). La usan la sesión, con una tarea en curso, y el cierre de una tarea que D0 clasificó como charla. */
  generateChat?(input: ChatInput, signal?: AbortSignal): Promise<ChatReply>;
}

// ───────────────────────── Dependencias del motor ─────────────────────────

/** El sobre por defecto de un agente (configuración). */
export interface AgentDefaults {
  readonly permission: "read" | "edit" | "full";
  readonly network: boolean;
  readonly maxMinutes: number;
  /** Carpeta de trabajo si la tarea no nombra ninguna; "" = ninguna. */
  readonly workdir: string;
  /** Modelo que eligió el usuario; "" = el del agente. */
  readonly model: string;
}

export interface EngineDeps {
  /** Sobre por defecto de los agentes externos (ruta `agents`), leído en cada lanzamiento; sin él, `AGENT_DEFAULTS`. */
  readonly agentDefaults?: () => AgentDefaults;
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
  /** ¿El archivo tiene la marca de internet de Windows (`Zone.Identifier`)? Etiqueta las lecturas de archivos descargados (taint). Omitida = el disco real. */
  readonly zoneMarked?: (path: string) => boolean;
  /** Diario de deshacer (doc 07): copia lo que una escritura va a pisar o borrar antes de ejecutarla. Omitido = sin diario (las pruebas que no lo miran). */
  readonly journal?: JournalStore;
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
  /** La última tarea de la sesión cuando esta empezó (pedido y comienzo de la respuesta, para la consulta de continuación); `null` u omitida = sin hilo. */
  readonly previousTask?: PreviousTask | null;
  /** Id de la tarea anterior (auditoría `recalled.from` para el hilo). */
  readonly previousTaskId?: string | null;
  /**
   * Entidades de la sesión (doc de rediseño 05 §5) como `recalled` fuente `session`: `previous`, las de la tarea anterior, entran solo si la continuación acepta; `matched`, las de
   * tareas más viejas que el pedido nombra, entran siempre.
   */
  readonly sessionEntities?: { readonly previous: readonly RecalledInput[]; readonly matched: readonly RecalledInput[] };
  /** Seguir una tarea cortada por un reinicio (doc 05 §8): el plan empieza con estos ítems (los que faltaban), sin D0 ni lista nueva. */
  readonly seedItems?: readonly string[];
  /** Tope de pausa acumulada (ms) por consulta ante un modelo no disponible; omitido = sin pausa (0). */
  readonly modelUnavailablePauseMaxMs?: () => number;
  /** Receptor de la traza. Sin él, no se captura nada. */
  readonly sink?: CaptureSink;
}
