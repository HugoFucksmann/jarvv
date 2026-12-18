/**
 * JARVIS Core — Procesador de resultados de herramientas
 *
 * Convierte el resultado MCP crudo en lo que el ejecutor necesita para registrar la llamada:
 * el `status` de lo que hizo la herramienta (sin veredicto), el `summary` recortado, si se omitió contenido
 * (`truncated`: el ejecutor lo usa para decidir si la llamada lleva `ref`), el texto crudo que va a la ref y, en las
 * herramientas de procesos, la señal `process`. No guarda nada, no toca el contexto, no conoce tareas ni refs, y no
 * sanea (el saneado lo hacen las vistas). `exception` e `interrupted` los produce el ejecutor.
 */

import type { ProviderCallResult, ProviderContentItem } from "../types/provider.ts";
import type { CallStatus } from "../ctx/types.ts";

import { getToolPolicy } from "../tools/manifest.ts";
import { isRecord } from "../utils.ts";
import { fitToCap } from "../text.ts";
import { selectExtractor } from "./extractors/index.ts";
import type { ExtractorInput, ProcessSignal } from "./extractors/types.ts";
import { readToolResult } from "../tools/result.ts";
import { BUDGET } from "../budget.ts";


export type { ProcessSignal } from "./extractors/types.ts";

/** Estados que puede producir el procesador (los de una llamada que terminó de ejecutarse, más `denied` del servidor). */

type ProcessedStatus = Extract<CallStatus, "ok" | "no_data" | "not_found" | "tool_error" | "denied" | "waiting_input">;

export interface ProcessedResult {
  status: ProcessedStatus;
  /** Resultado recortado a `BUDGET.summaryMax`, sin claves de ref; `null` cuando el `status` basta. */
  summary: string | null;
  /** `true` si el resumen no contiene el resultado completo: el extractor omitió contenido o hubo que recortar al tope. */
  truncated: boolean;
  /** Resultado crudo (bloques `text` unidos con `\n` y `trim()`): es lo que se guarda en la ref. Puede ser `""`. */
  fullText: string;
  /** Solo en las herramientas de procesos y solo si el pid se conoce. */
  process?: ProcessSignal;
  /** Solo con `waiting_input`: lo que el proceso pide. */
  prompt?: string;
}

interface CollectedContent {
  /** Texto de todos los elementos `text`, unido y sin espacios en los extremos. */
  text: string;
  /** Campos de los elementos `text` que son JSON (un arreglo se expone como `results`). */
  embeddedPayload: Record<string, unknown>;
}

const looksLikeJson = (s: string): boolean =>
  (s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"));

function tryParseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined; // Texto con forma de JSON que no lo es: se trata solo como texto.
  }
}

/** Los elementos que no son `text` (imagen, recurso) no aportan texto: no se guardan ni dejan marca. */
function collectContent(items: readonly ProviderContentItem[]): CollectedContent {
  const textPieces: string[] = [];
  let embeddedPayload: Record<string, unknown> = {};

  for (const item of items) {
    if (item.type !== "text" || typeof item.text !== "string") continue;
    textPieces.push(item.text);
    const trimmed = item.text.trim();
    if (!looksLikeJson(trimmed)) continue;
    const parsed = tryParseJson(trimmed);
    if (Array.isArray(parsed)) {
      embeddedPayload.results = parsed;
    } else if (isRecord(parsed)) {
      embeddedPayload = { ...embeddedPayload, ...parsed };
    }
  }
  return { text: textPieces.join("\n").trim(), embeddedPayload };
}

/**
 * Campos de control del resultado: código de salida y tiempo agotado. ÚNICO punto donde se leen del resultado MCP y
 * del JSON embebido en el texto. Hoy valen para cualquier herramienta; restringir el JSON
 * embebido a las herramientas de procesos es una decisión pendiente.
 */
function controlFieldsOf(merged: Record<string, unknown>): { exitCode: number | undefined; timedOut: boolean } {
  return {
    exitCode: typeof merged.exit_code === "number" ? merged.exit_code : undefined,
    timedOut: Boolean(merged.timed_out),
  };
}

/**
 * Procesa el resultado de una herramienta ya despachada.
 *
 * Precedencia del `status`:
 *  1. `denied`: resultado con error que trae `[DENIED]` o "access denied" (política del servidor). Un texto exitoso
 *     que contenga esa frase es dato (un archivo, una página) y no cuenta.
 *  2. `not_found`: en una herramienta propia, por sus datos: `reason: "not_found"` (la ruta no existe, lectura o escritura) o, en una lectura de la terminal que falló,
 *     la categoría `ObjectNotFound` de PowerShell (`errorCategories`). En un servidor externo, por su texto: empieza con `[NOT_FOUND]`, o es un error con ese marcador,
 *     "not found" o ENOENT.
 *  3. `tool_error`: error, `success = false`, tiempo agotado o código de salida distinto de 0.
 *  4. `no_data`: salida vacía en una herramienta con `emptyIsError`, o el extractor marcó `empty_output`.
 *  5. `ok`.
 */
export function processResult(
  provider: string,
  tool: string,
  rawResult: ProviderCallResult,
  args: Record<string, unknown>,
  /** El tipo de la llamada ya clasificada (un `run_command` de solo lectura es `read`); sin él, el de la política de la herramienta. */
  kind?: "read" | "write"
): ProcessedResult {
  const isError = Boolean(rawResult.isError);
  const success = rawResult.success !== undefined ? Boolean(rawResult.success) : !isError;

  const { text, embeddedPayload } = collectContent(rawResult.content || []);
  // Un resultado nativo trae aparte lo que ve el modelo (`text`) y el texto completo (`raw`): este último es el que va a la ref.
  const native = readToolResult(rawResult);
  const fullText = native === null ? text : native.raw.trim();
  // Forma libre: los extractores leen los campos propios de cada servidor (process_id, exit_code…).
  // biome-ignore lint/suspicious/noExplicitAny: forma libre; cada extractor lee los campos propios de su servidor.
  const mergedData: Record<string, any> = { ...rawResult, ...embeddedPayload };
  const policy = getToolPolicy(provider, tool);

  const input: ExtractorInput = { provider, tool, args, isError, success, fullText, mergedData, ...(native === null ? {} : { native }) };
  const extracted = selectExtractor(provider, tool, isError, native !== null)(input);

  // Los marcadores de error se buscan en lo que ve el modelo (en un resultado nativo, `raw` puede ser una página cualquiera).
  const lowerText = text.toLowerCase();
  const denied = isError && (native?.data.reason === "denied" || text.includes("[DENIED]") || lowerText.includes("access denied"));
  const control = controlFieldsOf(mergedData);
  const exitCode = control.exitCode ?? extracted.signals?.exit_code;
  const failed = isError || !success || control.timedOut || (exitCode !== undefined && exitCode !== 0);
  // «La ruta no existe» es `not_found` y no un error de la herramienta: una lectura reintenta una vez y el ítem se reescribe; como `tool_error`, la escalera probaba otra
  // herramienta y otra ruta sobre lo mismo (11 llamadas en la corrida real del 2026-12-17). Una escritura que no encontró la ruta no escribió nada (`WRITE_NOT_FOUND_NOTE`).
  // En las herramientas propias lo dicen sus datos, no su texto: el motivo de la ruta (`pathFailureData`) y, en la terminal, la categoría de error de PowerShell, que no
  // depende del idioma del sistema. Solo en una lectura: un comando que escribe y falló pudo haber hecho parte del cambio.
  const readCall = (kind ?? (policy.mutates ? "write" : "read")) === "read";
  const categories = Array.isArray(native?.data.errorCategories) ? (native.data.errorCategories as unknown[]) : [];
  const notFound =
    native !== null
      ? (isError && native.data.reason === "not_found") || (failed && readCall && categories.includes("ObjectNotFound"))
      : text.startsWith("[NOT_FOUND]") || (isError && (text.includes("[NOT_FOUND]") || lowerText.includes("not found") || /\benoent\b|no such file or directory/.test(lowerText)));
  const noData = (policy.emptyIsError === true && text.length === 0) || extracted.signals?.empty_output === true;
  const waiting = extracted.signals?.waiting_input;

  const status: ProcessedStatus = denied
    ? "denied"
    : notFound
      ? "not_found"
      : failed
        ? "tool_error"
        : waiting !== undefined
          ? "waiting_input"
          : noData
            ? "no_data"
            : "ok";

  // Nunca `""`. Red de seguridad: ningún extractor puede dejar pasar un resumen mayor que el tope.
  let summary = extracted.summary !== null && extracted.summary.trim().length > 0 ? extracted.summary : null;
  let truncated = extracted.truncated;
  if (summary !== null && summary.length > BUDGET.summaryMax) {
    summary = fitToCap(summary, BUDGET.summaryMax).text;
    truncated = true;
  }

  return {
    status,
    summary,
    truncated,
    fullText,
    ...(extracted.process ? { process: extracted.process } : {}),
    ...(status === "waiting_input" && waiting !== undefined ? { prompt: waiting.prompt } : {}),
  };
}
