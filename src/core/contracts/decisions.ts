/** Decisiones: entradas, resultados y la interfaz `IActionDecision` que implementa el modelo de decisión. */

import type { FirstQueryKind } from "../types/firstQuery.ts";
import type { VerdictReason } from "../ctx/index.ts";
import type { ProviderTool } from "../types/provider.ts";
import type { TimeSpan } from "../types/audit.ts";
import type { ExecutableRoute } from "../types/routes.ts";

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

/**
 * Uso de lo averiguado en un entregable (`engine/task/planClosure.ts`): por cada sospecha de la comprobación de texto (al archivo le falta la mitad o más de los valores de un
 * hallazgo), ¿el archivo igual contiene lo averiguado, o un resultado hecho con eso (un total, un promedio, una traducción, un resumen)? El texto solo ve valores copiados.
 */
export interface DeliverableUseInput {
  readonly request: string;
  readonly items: readonly { readonly goal: string; readonly finding: string; readonly file: string }[];
}

/** `uses[i]` es la probabilidad de que el archivo de `items[i]` contenga lo averiguado o un resultado hecho con eso; sin umbral: lo aplica el punto `deliverable_use`. */
export type DeliverableUseDecision = Omit<DecisionTrace, "probabilities"> & { readonly uses: readonly number[] };

/**
 * Lugar nombrado (`engine/call/authorize.ts`): el destino de una escritura que la procedencia no encontró en ninguna fuente (`taint.ts`, «destino sin nombrar») está en una
 * carpeta del usuario y sus subcarpetas aparecen en el pedido. ¿El pedido pone el resultado en esa carpeta, con cualquier palabra o idioma («en el escritorio», «on my desktop»)?
 */
export interface PlaceNamedInput {
  readonly request: string;
  /** La carpeta del usuario, por su nombre en inglés (`Desktop`, `Documents`, `Downloads`). */
  readonly folder: string;
}

/** `named` es la probabilidad de que el pedido nombre ese lugar; sin umbral: lo aplica el punto `place_named`. */
export type PlaceNamedDecision = Omit<DecisionTrace, "probabilities"> & { readonly named: number };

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
  /** Uso de lo averiguado en el entregable, para las sospechas del cierre por plan. Opcional: sin ella, cada sospecha es un hueco (la regla de texto sola). */
  checkDeliverables?(input: DeliverableUseInput, signal?: AbortSignal): Promise<DeliverableUseDecision>;
  /** ¿El pedido nombra el destino de una escritura que la procedencia no encontró? Opcional: sin ella, el destino sin nombrar se pregunta al usuario. */
  placeNamed?(input: PlaceNamedInput, signal?: AbortSignal): Promise<PlaceNamedDecision>;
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
