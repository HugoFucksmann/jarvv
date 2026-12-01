/**
 * JARVIS Core — Lo que el modelo ve de las herramientas de un destino.
 *
 * El proveedor describe a su manera sus herramientas y parámetros (su contrato MCP); lo que reciben Decisión 2 y el generador de argumentos es otra cosa: el criterio y la
 * ayuda del catálogo (`prompt`), que SUSTITUYEN a los del proveedor. Acá se arma esa vista a partir de lo que descubrió el servidor.
 */

import type { ProviderTool } from "../types/provider.ts";
import type { ExecutableRoute } from "../types/routes.ts";
import { serverOf } from "../types/routes.ts";
import { findTool } from "./catalog/index.ts";

/** Deja en el esquema solo los parámetros permitidos; `validateArgs` rechaza cualquier otro (additionalProperties: false). */
function restrictParams(schema: ProviderTool["inputSchema"], params: readonly string[]): ProviderTool["inputSchema"] {
  const properties = Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([name]) => params.includes(name)));
  return { ...schema, properties, additionalProperties: false };
}

const warnedNotes = new Set<string>();

/**
 * Pone en el esquema la ayuda de cada parámetro (campo `description`, que el modelo ve en SCHEMA). La del catálogo prevalece sobre la del proveedor. Una ayuda para un
 * parámetro que el proveedor ya no expone indica una desviación del catálogo: se avisa una sola vez.
 */
function annotateParams(schema: ProviderTool["inputSchema"], tool: string, notes: Readonly<Record<string, string>>): ProviderTool["inputSchema"] {
  const properties: Record<string, unknown> = { ...(schema.properties ?? {}) };
  for (const [param, note] of Object.entries(notes)) {
    const prop = properties[param];
    if (prop === undefined || typeof prop !== "object" || prop === null) {
      if (!warnedNotes.has(`${tool}.${param}`)) {
        warnedNotes.add(`${tool}.${param}`);
        console.warn(`[Catálogo] '${tool}': el servidor no expone el parámetro '${param}' al que el catálogo añade una nota.`);
      }
      continue;
    }
    properties[param] = { ...prop, description: note };
  }
  return { ...schema, properties };
}

/**
 * Lista cerrada: de las herramientas que expone el servidor del destino, conserva solo las que el catálogo ofrece bajo ese destino, sustituye la descripción por el criterio
 * del catálogo, añade la ayuda de sus parámetros y, si la herramienta declara `params`, restringe su esquema a esos parámetros. Conserva el `name` real del servidor.
 */
export function applyDestination(route: ExecutableRoute, tools: readonly ProviderTool[]): ProviderTool[] {
  const server = serverOf(route);
  const offered: ProviderTool[] = [];
  for (const t of tools) {
    const d = findTool(server, t.name);
    if (d?.route !== route || d.internal === true || d.description === undefined) continue;
    let inputSchema = d.params ? restrictParams(t.inputSchema, d.params) : t.inputSchema;
    if (d.notes) inputSchema = annotateParams(inputSchema, t.name, d.notes);
    offered.push({ ...t, description: d.description, inputSchema });
  }
  return offered;
}
