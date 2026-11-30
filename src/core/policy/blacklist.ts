/**
 * JARVIS Core — Lista negra de herramientas (editable en `jarvis-config.json`, clave `blacklist`) y reglas de comandos.
 *
 * Es una regla determinista, aparte de Guard: Guard deniega lo catastrófico (`tool_rejected` con su motivo, sin cerrar la tarea:
 * el modelo prueba otro camino hasta `maxDeniedPerStep`); un acierto de la lista negra tampoco cierra la tarea. Las lecturas nunca se miran: la lista solo se mira en herramientas que modifican el sistema.
 *
 * Dos niveles (`level`), con efecto distinto según `autoMode` (lo aplica `call/runner.ts`, fases 6a, 7 y 8):
 * - `blocked` (nivel 1): manual, se pregunta al usuario; automático, `tool_rejected` con la razón escrita (el modelo sigue con otro
 *   comando u otros argumentos).
 * - `sensitive` (nivel 2): manual, se pregunta al usuario; automático, lo decide D3 con el umbral estricto `THRESHOLDS.reviewSensitive`.
 *
 * Hay dos fuentes de coincidencias, y gana el nivel más grave:
 * 1. Reglas integradas: las de comando (`commandRules.ts`: Windows y Linux, miran comando y ruta juntos) para todo argumento `command`/`cmd`, y las de las
 *    tools nativas (`toolRules.ts`: apagar, borrar carpetas críticas, escribir o bajar ejecutables). Se aplican siempre, aunque `blacklist` esté vacía,
 *    a toda herramienta que modifica el sistema.
 * 2. Entradas de la configuración (abajo). Sin `level` valen `blocked`.
 *
 * Cada entrada nombra una herramienta (`run_command` o `jarvis_terminal:run_command`, sin distinguir mayúsculas) y, si se
 * quiere, un patrón que se prueba sobre los argumentos escritos como Guard los lee (JSON en minúsculas, `\\` → `/`, espacios
 * colapsados). Sin patrón se rechaza toda llamada a la herramienta y esta deja de ofrecerse a la decisión de herramienta.
 */

import { classify, commandOf } from "./commandRules.ts";
import { classifyToolCall } from "./toolRules.ts";
import { defaultHomeDirs } from "./homeDirs.ts";

export type ListLevel = "blocked" | "sensitive";

export interface BlacklistEntry {
  /** `herramienta` o `servidor:herramienta`. */
  readonly tool: string;
  /** Expresión regular (sin distinguir mayúsculas) sobre los argumentos; sin ella, toda llamada. */
  readonly pattern?: string;
  /** Texto que ve el modelo al rechazar la llamada. */
  readonly reason: string;
  /** Nivel de la entrada; sin él, `blocked`. */
  readonly level?: ListLevel;
}

interface CompiledEntry {
  readonly server: string | null;
  readonly tool: string;
  readonly pattern: RegExp | null;
  readonly reason: string;
  readonly level: ListLevel;
}

export type Blacklist = readonly CompiledEntry[];

export const EMPTY_BLACKLIST: Blacklist = [];

/** Compila las entradas; una entrada con un patrón que no es una expresión regular válida se descarta (se avisa por consola). */
export function compileBlacklist(entries: readonly BlacklistEntry[]): Blacklist {
  const out: CompiledEntry[] = [];
  for (const entry of entries) {
    const [server, tool] = entry.tool.includes(":") ? entry.tool.toLowerCase().split(":", 2) : [null, entry.tool.toLowerCase()];
    try {
      out.push({ server, tool, pattern: entry.pattern ? new RegExp(entry.pattern, "i") : null, reason: entry.reason, level: entry.level ?? "blocked" });
    } catch {
      console.warn(`[Blacklist] patrón inválido en '${entry.tool}': ${entry.pattern}`);
    }
  }
  return out;
}

const matchesTool = (entry: CompiledEntry, provider: string, tool: string): boolean =>
  entry.tool === tool.toLowerCase() && (entry.server === null || entry.server === provider.toLowerCase());

const normalizeArgs = (args: Record<string, unknown>): string => JSON.stringify(args).toLowerCase().replace(/\\\\/g, "/").replace(/\s+/g, " ");

/** ¿La herramienta está vetada entera (entrada sin patrón, de nivel `blocked`) y modifica el sistema? Entonces no se ofrece a la decisión de herramienta. */
export function isBlacklistedTool(list: Blacklist, provider: string, tool: string, mutates: boolean): boolean {
  return mutates && list.some((e) => e.pattern === null && e.level === "blocked" && matchesTool(e, provider, tool));
}

/** Coincidencia con la lista: nivel, razón para el modelo e identificador de la regla. */
export interface ListHit {
  readonly level: ListLevel;
  readonly reason: string;
  readonly id: string;
}

const BLOCKED_HINT = "Do not retry this command. Reach the goal another way with a safer command, or say it cannot be done.";

/**
 * Coincidencia más grave de la llamada con las reglas de comando integradas y con la lista de la configuración; `null` si pasa
 * (o si la herramienta no modifica el sistema). Un hallazgo `guard` de las reglas integradas llega aquí solo si Guard no lo vio
 * (otro nombre de argumento): se trata como `blocked`.
 */
export function blacklistMatch(
  list: Blacklist,
  provider: string,
  tool: string,
  mutates: boolean,
  args: Record<string, unknown>,
  homeDirs: readonly string[] = defaultHomeDirs(),
): ListHit | null {
  if (!mutates) return null;
  let best: ListHit | null = null;
  const consider = (candidate: ListHit): void => {
    if (best === null || (candidate.level === "blocked" && best.level === "sensitive")) best = candidate;
  };

  const command = commandOf(args);
  if (command !== null) {
    const found = classify(command, { homeDirs });
    if (found !== null) {
      const level: ListLevel = found.tier === "sensitive" ? "sensitive" : "blocked";
      consider({ level, id: found.id, reason: level === "blocked" ? `${found.reason} ${BLOCKED_HINT}` : found.reason });
    }
  }

  // Las tools nativas que modifican el sistema tienen la misma clasificación que su comando equivalente (`toolRules.ts`).
  const native = classifyToolCall(tool.toLowerCase(), args, homeDirs);
  if (native !== null) {
    const level: ListLevel = native.tier === "sensitive" ? "sensitive" : "blocked";
    consider({ level, id: native.id, reason: level === "blocked" ? `${native.reason} ${BLOCKED_HINT}` : native.reason });
  }

  const text = normalizeArgs(args);
  for (const e of list) {
    if (matchesTool(e, provider, tool) && (e.pattern === null || e.pattern.test(text))) {
      consider({ level: e.level, id: `config:${e.tool}`, reason: e.level === "blocked" ? `${e.reason} ${BLOCKED_HINT}` : e.reason });
    }
  }
  return best;
}