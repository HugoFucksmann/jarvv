/** Lectura de las respuestas del modelo generativo: JSON, esquemas de argumentos y listas de pendientes. */

import type { ProviderTool } from "../types/provider.ts";
import { TRUNCATED } from "./stageRequests.ts";
import { isRecord, schemaTypes } from "../utils.ts";
import { ok, fail } from "./llmTypes.ts";
import type { LlmDispatchResult, Validation } from "./llmTypes.ts";

/** Quita bloques <think>: cerrados, un </think> huérfano (la apertura iba en el template) y uno sin cierre. */
export function stripThink(raw: string): string {
  let s = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const orphanClose = s.toLowerCase().lastIndexOf("</think>");
  if (orphanClose >= 0) s = s.slice(orphanClose + "</think>".length);
  return s.replace(/<think>[\s\S]*$/i, "").trim();
}

/**
 * Respuesta del servidor apta para registros, eventos y trazas. Es una lista blanca: solo salen campos
 * conocidos y `content` sin bloques <think>, así que ningún campo de razonamiento del servidor
 * (`reasoning`, `reasoning_content`, etc.) llega a un registro, sea cual sea su nombre.
 */
function sanitizedRawOutput(root: Record<string, unknown>, choice: Record<string, unknown>, content: string): string {
  return JSON.stringify({
    id: root.id,
    model: root.model,
    choices: [{
      index: choice.index,
      finish_reason: choice.finish_reason,
      message: { role: "assistant", content: stripThink(content) },
    }],
    usage: root.usage,
  }, null, 2);
}

/** Índice de la llave que cierra la abierta en `start`, respetando strings y escapes; -1 si no cierra. */
function closingBraceIndex(s: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Primer objeto JSON de llaves balanceadas que se pueda parsear como objeto. */
function extractJsonObject(s: string): Record<string, unknown> | null {
  for (let start = s.indexOf("{"); start >= 0; start = s.indexOf("{", start + 1)) {
    const end = closingBraceIndex(s, start);
    if (end < 0) continue;
    try {
      const parsed: unknown = JSON.parse(s.slice(start, end + 1));
      if (isRecord(parsed)) return parsed;
    } catch {
      // Llaves balanceadas que no son JSON: seguir con la siguiente llave.
    }
  }
  return null;
}

/**
 * Objeto JSON de la salida del modelo, sin bloques <think>. Orden: JSON directo del texto completo, JSON
 * directo del bloque ```json y objeto de llaves balanceadas (primero en el bloque, luego en el texto).
 * El JSON directo va antes que el fence porque sus propios strings pueden contener fences (p. ej. un
 * campo de texto con markdown). Un JSON válido que no sea objeto (p. ej. un arreglo) devuelve null.
 */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = stripThink(raw);
  if (!cleaned) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  const fencedBody = fenced ? fenced[1].trim() : "";

  for (const candidate of [cleaned, fencedBody].filter(Boolean)) {
    try {
      const value: unknown = JSON.parse(candidate);
      return isRecord(value) ? value : null;
    } catch {
      // No es JSON directo: probar el siguiente candidato.
    }
  }

  for (const candidate of [fencedBody, cleaned].filter(Boolean)) {
    const found = extractJsonObject(candidate);
    if (found) return found;
  }
  return null;
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  switch (t) {
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "boolean": return typeof v === "boolean";
    case "array": return Array.isArray(v);
    case "object": return isRecord(v);
    case "null": return v === null;
    default: return true; // tipo desconocido: no se rechaza
  }
}

/**
 * Valida los argumentos contra el inputSchema real de la tool (solo nivel superior):
 * requeridos presentes y no nulos, tipo y enum de cada propiedad declarada.
 * No valida anidados ni resuelve $ref/$defs.
 */
export function validateArgs(args: Record<string, unknown>, schema: ProviderTool["inputSchema"]): string | null {
  const props = isRecord(schema.properties) ? schema.properties : {};
  const problems: string[] = [];

  const missing = (schema.required ?? []).filter((k) => args[k] === undefined || args[k] === null);
  if (missing.length > 0) problems.push(`faltan campos requeridos: ${missing.join(", ")}`);

  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(props, key)) {
      if (schema.additionalProperties === false) problems.push(`parámetro no definido en el schema: ${key}`);
      continue;
    }
    const prop = props[key];
    if (isRecord(prop) && Array.isArray(prop.enum) && !prop.enum.includes(value)) {
      problems.push(`${key}: valor fuera del enum`);
      continue;
    }
    const types = schemaTypes(prop);
    if (types.size > 0 && ![...types].some((t) => matchesType(value, t))) {
      problems.push(`${key}: se esperaba ${[...types].join("|")} y se recibió ${typeName(value)}`);
    }
  }
  return problems.length > 0 ? problems.join("; ") : null;
}

/** Valida la lista de pendientes (o la reescritura, `field = "replace"`): arreglo de textos no vacíos (puede venir vacío). */
export function parsePendingList(raw: unknown, field = "pending"): { pending: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: `'${field}' debe ser un arreglo` };
  const pending: string[] = [];
  for (const [i, item] of raw.entries()) {
    const text = typeof item === "string" ? item.trim() : "";
    if (!text) return { error: `pendiente ${i + 1}: texto vacío` };
    pending.push(text);
  }
  return { pending };
}

/** Error de reintento de toda salida JSON no extraíble (lo reutiliza el eval). */
const NOT_JSON = "la respuesta no es un objeto JSON válido";

/** Primer filtro de toda salida JSON: sin truncar y con un objeto parseable. */
export const parseObjectOutput = (r: LlmDispatchResult): Validation<Record<string, unknown>> => {
  if (r.truncated) return fail(TRUNCATED);
  const parsed = parseJsonObject(r.content);
  return parsed ? ok(parsed) : fail(NOT_JSON);
};

/** Campos de una respuesta /v1/chat/completions; lo ausente o mal tipado toma un valor neutro. */
interface Completion {
  content: string;
  finishReason: string;
  promptTokens: number;
  completionTokens: number;
  /** Único punto por el que la respuesta cruda llega a memoria, eventos y trazas: sin pensamiento del modelo. */
  rawOutput: string;
}

export function readCompletion(data: unknown): Completion {
  const root: Record<string, unknown> = isRecord(data) ? data : {};
  const choice: Record<string, unknown> = Array.isArray(root.choices) && isRecord(root.choices[0]) ? root.choices[0] : {};
  const message: Record<string, unknown> = isRecord(choice.message) ? choice.message : {};
  const usage: Record<string, unknown> = isRecord(root.usage) ? root.usage : {};
  const content = typeof message.content === "string" ? message.content : "";
  return {
    content,
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "unknown",
    promptTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
    completionTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
    rawOutput: sanitizedRawOutput(root, choice, content),
  };
}

/**
 * La charla no pregunta (la respuesta no tiene a dónde volver: el próximo mensaje se enruta de nuevo) y el modelo pregunta igual («Buen día, ¿en qué puedo ayudarte?»):
 * se sacan las preguntas, enteras o desde la coma que las introduce. Si no queda nada, la salida no sirve.
 */
export function withoutQuestions(text: string): string {
  return text
    .replace(/,?\s*¿[^?]*\?/g, ".")
    .replace(/(^|[.!]\s+)[^.!?¿]*\?/g, "$1")
    .replace(/\s*\.(\s*\.)+/g, ".")
    .replace(/^[\s.]+/, "")
    .trim();
}
