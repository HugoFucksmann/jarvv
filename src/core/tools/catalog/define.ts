/**
 * JARVIS Core — Cómo se declara una herramienta del catálogo.
 *
 * Cada herramienta es un objeto con grupos de campos según quién los lee. Agregar una herramienta es agregar su objeto en el archivo de su ruta
 * (`catalog/<ruta>.ts`) y su módulo de ejecución en `src/tools/`; todo lo que el sistema sabe de ella está en su objeto: lo que ve el modelo, cómo se comporta el motor, sus topes
 * y, si modifica el sistema, sus efectos (nivel de aprobación, poscondición de disco, destino y reglas de peligro; ver `effects.ts`). Solo si el formato de su resultado lo
 * justifica, además, su extractor en `result/extractors/index.ts`.
 *
 * ```
 * tool({
 *   route: "files_read",                 // a qué destino pertenece; de ahí sale el servidor
 *   name: "find_files",                  // el nombre real que expone el proveedor
 *   capability: "FILE_READ",             // el tipo de riesgo: de él salen `requiresApproval` y `mutates`
 *   prompt: {                            // LO QUE LEE EL MODELO
 *     criterion: "Find files by name.",  //   D2 elige la herramienta por este texto; el generador de argumentos lo ve como `TOOL:` (máx. MAX_TOOL_DESC_CHARS)
 *     params: { path: "Folder…" },       //   parámetros que se ofrecen → su ayuda, que va en el esquema (máx. MAX_PARAM_NOTE_CHARS); sin `params` se ofrecen todos
 *     derived: { oldText: "…" },         //   qué hacer si un parámetro que sale de los DATOS llega vacío (no es información que falte)
 *   },
 *   behavior: { repeat: "retry_failed" },// CÓMO SE COMPORTA el motor con ella: repetición, vacío = error, texto compuesto con lecturas
 *   limits: { timeoutMs: 15_000 },       // TOPES: plazo y recorte de los strings de `args`
 *   effects: { tier, disk, writes },     // EFECTOS (obligatorios si `capability` modifica el sistema): ver `effects.ts`
 * })
 * ```
 *
 * Las herramientas que una tool compuesta usa por dentro (`internalTool`) no se ofrecen a Decisión: tienen política y Guard como las demás, pero no `prompt`.
 *
 * El texto que lee el modelo sale solo de `prompt` (el proveedor puede traer sus propias descripciones: el catálogo las sustituye, ver `modelSchema.ts`).
 */

import { ROUTE_SERVERS } from "../../types/routes.ts";
import { MAX_PARAM_NOTE_CHARS, MAX_TOOL_DESC_CHARS } from "../../types/limits.ts";
import type { Capability, RepeatPolicy, ToolPolicy } from "../../types/policy.ts";
import type { ExecutableRoute, ProviderName } from "../../types/routes.ts";
import type { ReadEffects, ToolEffects, WriteEffects } from "./effects.ts";

/** Una herramienta ya resuelta: lo que consulta el resto del código. */
export interface ToolDefinition {
  readonly name: string;
  readonly route: ExecutableRoute;
  readonly server: ProviderName;
  /** El criterio de D2 (`prompt.criterion`). Solo las herramientas que se ofrecen al modelo; las `internal` no lo tienen. */
  readonly description?: string;
  /** Parámetros que se ofrecen al modelo; sin esta lista se ofrecen todos los del esquema del proveedor. */
  readonly params?: readonly string[];
  /** Ayuda de cada parámetro ofrecido (parámetro -> nota en inglés), que se inyecta en el esquema que ve el generador de argumentos. */
  readonly notes?: Readonly<Record<string, string>>;
  /** Excepciones al recorte por defecto de los strings de `args` al registrar la llamada (parámetro -> caracteres). */
  readonly argCaps?: Readonly<Record<string, number>>;
  /** Plazo de la herramienta en milisegundos (techo de cuánto espera una llamada de un proveedor nativo); sin él, el del transporte. */
  readonly timeoutMs?: number;
  /** Cuando la política de repetición depende de los argumentos de la llamada (`run_command`: esperar más salida de un `pid` repite los mismos argumentos). Gana a `policy.repeat`. */
  readonly repeatByArgs?: (args: Readonly<Record<string, unknown>>) => RepeatPolicy;
  /** El texto que escribe la herramienta sale de lo leído antes (compila lo que juntaron las lecturas): su vista de argumentos muestra todas las lecturas de la tarea, no solo las últimas. */
  readonly composesFromReads?: boolean;
  /** Solo la usa una tool compuesta por dentro: no entra en el catálogo de Decision. */
  readonly internal?: boolean;
  /** Los argumentos los arma el código, no el generador (agentes externos, doc de rediseño 03 §3.1): `engine/call/delegate.ts`. */
  readonly codeArgs?: boolean;
  /**
   * Parámetros obligatorios cuyo valor sale de los DATOS (un fragmento exacto de un archivo), no de algo que el usuario pueda dar: si llegan vacíos no es información que falta
   * (preguntarle al usuario es inútil), es un argumento mal armado. Parámetro -> qué hacer (en inglés, llega al generador de argumentos).
   */
  readonly derived?: Readonly<Record<string, string>>;
  /** Sus efectos (nivel de aprobación, poscondición, destino, peligro, salida a internet, verificación): ver `effects.ts`. */
  readonly effects?: Readonly<ToolEffects>;
  readonly policy: Readonly<ToolPolicy>;
}

/** Cómo se comporta el motor con la herramienta. */
interface ToolBehavior {
  /** Una salida vacía es un error (lecturas y búsquedas). */
  readonly emptyIsError?: boolean;
  /** Qué hacer con una llamada idéntica a una ya ejecutada (por defecto `strict`; `allow` para sondeos, `retry_failed` para la web). */
  readonly repeat?: RepeatPolicy;
  readonly repeatByArgs?: ToolDefinition["repeatByArgs"];
  readonly composesFromReads?: boolean;
  /** Ver `ToolDefinition.codeArgs`. */
  readonly codeArgs?: boolean;
}

interface ToolLimits {
  readonly timeoutMs?: number;
  /** Excepciones al recorte por defecto de los strings de `args` (parámetro -> caracteres). */
  readonly argCaps?: Readonly<Record<string, number>>;
}

/** Capacidades que no modifican el sistema. */
type ReadCapability = Extract<Capability, "READ" | "FILE_READ">;
/** Capacidades que sí lo modifican (o pueden): sus efectos son obligatorios. */
type WriteCapability = Exclude<Capability, ReadCapability>;

interface BaseToolSpec {
  readonly route: ExecutableRoute;
  readonly name: string;
  readonly prompt: {
    readonly criterion: string;
    readonly params?: Readonly<Record<string, string>>;
    readonly derived?: Readonly<Record<string, string>>;
  };
  readonly behavior?: ToolBehavior;
  readonly limits?: ToolLimits;
}

interface ReadToolSpec extends BaseToolSpec {
  readonly capability: ReadCapability;
  readonly effects: ReadEffects;
}

interface WriteToolSpec extends BaseToolSpec {
  readonly capability: WriteCapability;
  readonly effects: WriteEffects;
}

type ToolSpec = ReadToolSpec | WriteToolSpec;

interface InternalToolSpec {
  readonly server: ProviderName;
  readonly route: ExecutableRoute;
  readonly name: string;
  readonly capability: ReadCapability;
  readonly behavior?: ToolBehavior;
}

const NO_MUTATION = new Set<Capability>(["READ", "FILE_READ"]);
const NEEDS_APPROVAL = new Set<Capability>(["FILE_WRITE", "PROCESS_CONTROL", "COMMAND_EXECUTION", "DOWNLOAD", "CONFIGURATION", "DELEGATION"]);

function policyOf(capability: Capability, behavior: ToolBehavior = {}): Readonly<ToolPolicy> {
  return Object.freeze({
    capability,
    requiresApproval: NEEDS_APPROVAL.has(capability),
    mutates: !NO_MUTATION.has(capability),
    emptyIsError: behavior.emptyIsError ?? false,
    repeat: behavior.repeat ?? "strict",
  });
}

function checkLimits(id: string, limits: ToolLimits, offered: readonly string[] | undefined): void {
  for (const [param, cap] of Object.entries(limits.argCaps ?? {})) {
    if (!Number.isInteger(cap) || cap < 1) throw new Error(`[Catálogo] argCaps de '${id}.${param}': debe ser un entero positivo.`);
    if (offered && !offered.includes(param)) throw new Error(`[Catálogo] argCaps de '${id}.${param}': el parámetro no está en 'prompt.params'.`);
  }
}

/** Una herramienta que se ofrece al modelo. */
export function tool(spec: ToolSpec): ToolDefinition {
  const id = `${spec.route}:${spec.name}`;
  const { criterion, params, derived } = spec.prompt;
  if (criterion.length > MAX_TOOL_DESC_CHARS) throw new Error(`[Catálogo] criterio de '${id}' excede ${MAX_TOOL_DESC_CHARS} caracteres.`);
  for (const [param, note] of Object.entries(params ?? {})) {
    if (note.length > MAX_PARAM_NOTE_CHARS) throw new Error(`[Catálogo] ayuda de '${id}.${param}' excede ${MAX_PARAM_NOTE_CHARS} caracteres.`);
  }
  const limits = spec.limits ?? {};
  const offered = params ? Object.keys(params) : undefined;
  checkLimits(id, limits, offered);
  const behavior = spec.behavior ?? {};
  return Object.freeze({
    name: spec.name,
    route: spec.route,
    server: ROUTE_SERVERS[spec.route],
    description: criterion,
    params: offered,
    notes: params ? Object.freeze({ ...params }) : undefined,
    argCaps: limits.argCaps ? Object.freeze({ ...limits.argCaps }) : undefined,
    timeoutMs: limits.timeoutMs,
    repeatByArgs: behavior.repeatByArgs,
    composesFromReads: behavior.composesFromReads || undefined,
    codeArgs: behavior.codeArgs || undefined,
    derived: derived ? Object.freeze({ ...derived }) : undefined,
    effects: spec.effects ? Object.freeze({ ...spec.effects }) : undefined,
    internal: undefined,
    policy: policyOf(spec.capability, behavior),
  });
}

/** Herramienta de otro servidor que una tool compuesta usa por dentro: política y Guard como las demás, fuera del catálogo de Decision. */
export function internalTool(spec: InternalToolSpec): ToolDefinition {
  const behavior = spec.behavior ?? {};
  return Object.freeze({
    name: spec.name,
    route: spec.route,
    server: spec.server,
    repeatByArgs: behavior.repeatByArgs,
    composesFromReads: behavior.composesFromReads || undefined,
    internal: true,
    policy: policyOf(spec.capability, behavior),
  });
}
