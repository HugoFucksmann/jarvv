/**
 * JARVIS Core — El catálogo: todas las herramientas que Jarvis conoce, juntas, con su índice.
 *
 * Una tabla: (servidor, nombre) -> herramienta con su política derivada; es la ÚNICA fuente de políticas, de criterios de D2 y de ayuda de parámetros. Cada
 * herramienta se declara en el archivo de su ruta (`catalog/<ruta>.ts`, formato en `define.ts`). Lista cerrada: lo que un proveedor exponga y no figure acá no se ofrece a Decision.
 * Clave duplicada = error al arrancar.
 */

import { FILES_READ_TOOLS } from "./filesRead.ts";
import { FILES_WRITE_TOOLS } from "./filesWrite.ts";
import { MULTIMEDIA_TOOLS } from "./multimedia.ts";
import { TERMINAL_TOOLS } from "./terminal.ts";
import { WEB_TOOLS } from "./web.ts";
import { AGENT_TOOLS } from "./agents.ts";
import type { ToolDefinition } from "./define.ts";

export type { ToolDefinition } from "./define.ts";

/** Clave canónica de una herramienta (servidor + nombre, sin distinguir mayúsculas); la usan el catálogo y el registro de extractores. */
export const toolKey = (server: string, tool: string) => `${server}:${tool}`.toLowerCase();

/** Todas las herramientas, por ruta. Dentro de cada servidor el orden es el de los criterios de D2 (`sortByCatalog`). */
export const SYSTEM_TOOL_MANIFEST: readonly ToolDefinition[] = [...FILES_READ_TOOLS, ...FILES_WRITE_TOOLS, ...TERMINAL_TOOLS, ...MULTIMEDIA_TOOLS, ...WEB_TOOLS, ...AGENT_TOOLS];

const INDEX = new Map<string, ToolDefinition>();
for (const t of SYSTEM_TOOL_MANIFEST) {
  const k = toolKey(t.server, t.name);
  if (INDEX.has(k)) throw new Error(`[Catálogo] herramienta duplicada: ${k}`);
  INDEX.set(k, t);
}

/** Las herramientas por nombre solo (sin servidor): quien clasifica una llamada ya resuelta (nivel, poscondición, peligro) conoce el nombre de la herramienta. Un nombre repetido entre servidores es un error. */
const BY_NAME = new Map<string, ToolDefinition>();
for (const t of SYSTEM_TOOL_MANIFEST) {
  const name = t.name.toLowerCase();
  if (BY_NAME.has(name)) throw new Error(`[Catálogo] el nombre de herramienta '${t.name}' está en más de un servidor.`);
  BY_NAME.set(name, t);
}

/** Posición de cada herramienta en el catálogo, por clave. */
const RANK: ReadonlyMap<string, number> = new Map(SYSTEM_TOOL_MANIFEST.map((t, i) => [toolKey(t.server, t.name), i]));

export const findTool = (server: string, tool: string): ToolDefinition | undefined => INDEX.get(toolKey(server, tool));

export const findToolByName = (name: string): ToolDefinition | undefined => BY_NAME.get(name.toLowerCase());

export const rankOf = (server: string, tool: string): number | undefined => RANK.get(toolKey(server, tool));
