/** Dependencias con que se arma el motor. */

import type { RecalledInput } from "../ctx/index.ts";
import type { UserEnvironment } from "../environment.ts";
import type { DiskView } from "../types/disk.ts";
import type { MemoryProvider } from "../../memory/index.ts";
import type { Blacklist } from "../policy/blacklist.ts";
import type { ProtectedPaths } from "../policy/guard.ts";
import type { RefVault } from "../refs/refVault.ts";
import type { JournalStore } from "../journal/store.ts";
import type { CaptureSink } from "../trace/sink.ts";
import type { PreviousTask, IActionDecision } from "./decisions.ts";
import type { EngineLLM } from "./generation.ts";
import type { ToolProvider, TaskEndOutcome } from "../tools/provider.ts";
import type { ProviderTool } from "../types/provider.ts";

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

export interface IProviderRegistry {
  getProvider(name: string): ToolProvider | undefined;
  getDiscoveredTools(serverName: string, forceRefresh?: boolean): Promise<ProviderTool[]>;
  getUnavailableServers(): Record<string, { reason: string; since: number }>;
  validateToolExists(serverName: string, toolName: string): Promise<boolean>;
  /** Avisa a los proveedores que terminó una tarea, para que cierren lo que dejó corriendo (los procesos de `run_command`). */
  notifyTaskEnd?(taskId: string, outcome: TaskEndOutcome): Promise<void>;
}
