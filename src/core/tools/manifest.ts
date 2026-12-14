/**
 * JARVIS Core — Consultas al catálogo de herramientas: política, repetición, plazos, recortes y orden. Es la entrada pública del catálogo para el resto del código.
 *
 * Qué herramientas hay y cómo se declaran: `catalog/` (formato en `catalog/define.ts`). Lo que ve el modelo de ellas: `modelSchema.ts`. Acá solo se responden preguntas sobre una
 * herramienta por (servidor, nombre), insensible a mayúsculas; lo que no figura en el catálogo se trata como acción sensible (`UNKNOWN_TOOL_POLICY`, defensa en profundidad de Guard).
 * Sin herramientas de interfaz gráfica (clic, teclado, capturas, esperas de UI) ni meta (feedback, prompts, estadísticas): decisión de diseño vigente.
 */

import type { RepeatPolicy, ToolPolicy } from "../types/policy.ts";
import type { RuleFinding } from "../types/policy.ts";
import type { ToolEffects } from "./catalog/effects.ts";
import { findTool, findToolByName, rankOf, SYSTEM_TOOL_MANIFEST, toolKey } from "./catalog/index.ts";

export { applyDestination } from "./modelSchema.ts";
export { serverOf } from "../types/routes.ts";
export { SYSTEM_TOOL_MANIFEST, toolKey };
export type { ToolDefinition } from "./catalog/index.ts";

/**
 * Ordena las herramientas como el catálogo; las que no están en él van al final, en su orden. El orden en que
 * un servidor MCP las descubre cambia entre arranques y movía 2 de 82 elecciones de Decisión 2.
 */
export function sortByCatalog<T extends { readonly name: string }>(server: string, tools: readonly T[]): T[] {
  const rank = (t: T): number => rankOf(server, t.name) ?? Number.MAX_SAFE_INTEGER;
  return tools.map((t, i) => ({ t, i, r: rank(t) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.t);
}

/** Política para herramientas no catalogadas: tratadas como acción sensible. */
export const UNKNOWN_TOOL_POLICY: Readonly<ToolPolicy> = Object.freeze({
  capability: "COMMAND_EXECUTION",
  requiresApproval: true,
  mutates: true,
  emptyIsError: false,
  repeat: "strict",
});

export function isKnownTool(server: string, tool: string): boolean {
  return findTool(server, tool) !== undefined;
}

export function getToolPolicy(server: string, tool: string): Readonly<ToolPolicy> {
  return findTool(server, tool)?.policy ?? UNKNOWN_TOOL_POLICY;
}

/** Qué hacer cuando llega vacío un parámetro que sale de los datos (`derived`), o `null` si ese parámetro lo puede dar el usuario (o la herramienta no lo declara). Por nombre de herramienta: es único en el catálogo. */
export function derivedParamNote(tool: string, param: string): string | null {
  return findToolByName(tool)?.derived?.[param] ?? null;
}

// ───────────────────────── Efectos de una herramienta ─────────────────────────
// Lo que el catálogo declara de lo que hace una herramienta (`catalog/effects.ts`), por nombre: quien lo consulta ya tiene la llamada resuelta.

/** Los efectos declarados de una herramienta, o `undefined` si no está en el catálogo o no declara ninguno. */
export const effectsOf = (tool: string): Readonly<ToolEffects> | undefined => findToolByName(tool)?.effects;

/** El servidor de una herramienta del catálogo, por su nombre (el deshacer aplica un ajuste o el portapapeles fuera de una tarea). */
export const serverOfTool = (tool: string): string | undefined => findToolByName(tool)?.server;

/** ¿La herramienta crea o reemplaza lo que hay en una ruta (ahí no valen comodines ni nombres que Windows no admite)? */
export const isPathWriteTool = (tool: string): boolean => effectsOf(tool)?.writes !== undefined;

/** El argumento con la ruta que dejó la llamada. Las herramientas que no declaran destino usan `path`. */
export const placedPathArg = (tool: string): string => effectsOf(tool)?.writes ?? "path";

/** ¿Los argumentos de la herramienta salen a internet (datos sensibles piden confirmación)? */
export const isEgressTool = (server: string, tool: string): boolean => findTool(server, tool)?.effects?.egress === true;

/** La regla de peligro de una herramienta que modifica el sistema: la misma clasificación que su comando equivalente, o `null`. `homeDirs` son las carpetas de inicio reales. */
export function classifyToolCall(tool: string, args: Readonly<Record<string, unknown>>, homeDirs: readonly string[] = []): RuleFinding | null {
  return effectsOf(tool)?.danger?.(args, homeDirs) ?? null;
}

/** ¿El texto que escribe la herramienta sale de lo leído antes? Entonces su vista de argumentos muestra todas las lecturas de la tarea (`readsForContent`). */
export function composesFromReads(server: string, tool: string): boolean {
  return findTool(server, tool)?.composesFromReads === true;
}

/** ¿Los argumentos los arma el código (agentes externos)? */
export const argsByCode = (server: string, tool: string): boolean => findTool(server, tool)?.codeArgs === true;

/** `composesFromReads` por el nombre de la herramienta (el servidor sale del catálogo). */
export const toolComposesFromReads = (tool: string): boolean => findToolByName(tool)?.composesFromReads === true;

/** Política de repetición de una llamada: la de sus argumentos si la herramienta la declara así (`repeatByArgs`); si no, la de su política. */
export function repeatPolicyOf(server: string, tool: string, args: Readonly<Record<string, unknown>>): RepeatPolicy {
  return findTool(server, tool)?.repeatByArgs?.(args) ?? getToolPolicy(server, tool).repeat;
}

/** Plazo declarado de la herramienta en milisegundos, o `undefined` si no tiene (rige el del transporte). */
export function timeoutOf(server: string, tool: string): number | undefined {
  return findTool(server, tool)?.timeoutMs;
}

const NO_ARG_CAPS: Readonly<Record<string, number>> = Object.freeze({});

/** Excepciones al recorte por defecto de los strings de `args` de una herramienta (vacío si no tiene o no está catalogada). */
export function argCapsOf(server: string, tool: string): Readonly<Record<string, number>> {
  return findTool(server, tool)?.argCaps ?? NO_ARG_CAPS;
}

/**
 * `ARGS_MAX`: el mayor de `defaultCap` (`BUDGET.argsStringDefault`) y de todas las excepciones `argCaps` del catálogo.
 * Es el valor que se pasa a `create.context` (`argsStringMax`); `clipWithin` garantiza que ningún string recortado lo supere.
 */
export function argsMax(defaultCap: number): number {
  let max = defaultCap;
  for (const t of SYSTEM_TOOL_MANIFEST) {
    for (const cap of Object.values(t.argCaps ?? {})) max = Math.max(max, cap);
  }
  return max;
}
