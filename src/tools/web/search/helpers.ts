/** Funciones puras de `web_search`: guarda de versión, fechas, fragmentos y resultados de error. */

import { toolResult } from "../../../core/tools/result.ts";
import type { ProviderCallResult } from "../../../core/types/provider.ts";
import { isInternalHost } from "../args.ts";
import type { Ranked } from "../bm25.ts";
import type { Material, Source } from "../report.ts";
import { JUDGE_FOUND } from "./config.ts";
import type { Passage, Analysis } from "./types.ts";

export const NO_RESULTS = /\bno (?:results?|sources?|matches|pages?|documents?)\b|\bnothing (?:was )?found\b|\b0 (?:results|sources)\b/i;

/** Marca de un extracto del buscador en `text`: el modelo debe saber que no es texto de la página (puede estar desactualizado). */
export const SNIPPET_MARK = "(search result snippet) ";

export const passageOf = (c: Ranked): Passage => ({ n: c.chunk.n, text: c.chunk.text, score: c.score, ...(c.chunk.kind === "snippet" ? { snippet: true } : {}) });

export const fail = (message: string, data: Record<string, unknown> = {}, raw = message): ProviderCallResult =>
  toolResult({ text: message, raw, data: { state: "error", ...data }, isError: true });

export const NO_RESULTS_ANALYSIS: Analysis = { state: "no_results", passages: [], candidates: 0, judge: "off", judgeMeta: {} };
export const internalUrl = (url: string): boolean => {
  try {
    return isInternalHost(new URL(url).hostname);
  } catch {
    return true;
  }
};
/** Las versiones con puntos que nombra la pregunta (`22.0.0`, `3.12`): un pasaje que no las contiene habla de otra versión. */
export const versionsOf = (need: string): string[] => [...new Set([...need.matchAll(/\d+(?:\.\d+)+/g)].map((m) => m[0]))];
/**
 * Guarda de versión: si la pregunta nombra una versión exacta y el pasaje no la contiene, el juez no puede afirmar que responde (un extracto de «Latest release 26.13.1 … 22: LTS»
 * se aprobó para «¿cuándo salió la 22.0.0?»). Se limita la probabilidad justo por debajo del umbral de `found`: queda como mucho `partial` y se sigue leyendo páginas.
 */
export const guardVersions = (versions: readonly string[], text: string, p: number): number => (versions.every((v) => text.includes(v)) ? p : Math.min(p, JUDGE_FOUND - 0.01));
/** El fragmento con la fecha de su fuente delante: el juez la usa para distinguir lo reciente de lo viejo. */
export const dated = (source: Source | undefined, text: string): string => `[source date: ${source?.date ?? "unknown"}] ${text}`;
/** `AAAA-MM-DD` en la zona horaria del sistema (la fecha que ve el usuario). */
export const localDate = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const EMPTY: Material = { sources: [], docs: [], blocked: 0, diagnostics: {} };

export const textOf = (result: ProviderCallResult): string =>
  result.content
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text as string)
    .join("\n")
    .trim();
