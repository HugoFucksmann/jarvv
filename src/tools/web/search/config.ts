/** Nombres, topes y umbrales de `web_search`. */

import type { ToolRef } from "../../../core/tools/provider.ts";
import { FIXED_TIMEOUTS, TIMEOUT_DEFAULTS } from "../../../core/timeouts.ts";
import type { ProviderTool } from "../../../core/types/provider.ts";
import { FRESHNESS, MAX_DOMAINS, MAX_NEED_CHARS, MAX_URL_CHARS, MAX_URLS } from "../args.ts";

export const WEB_SERVER = "jarvis_web";
export const WEB_SEARCH = "web_search";
export const DOWNLOAD_FILE = "download_file";

/** Las herramientas de otro proveedor que usa por dentro: lo único que el `ToolHost` le deja llamar. */
export const WEB_DEPENDENCIES: readonly ToolRef[] = [
  { server: "free_search", tool: "search" },
  { server: "free_search", tool: "fetch" },
  { server: "free_search", tool: "read_doc" },
];

/** Antigüedad máxima de la caché de Free Search (por defecto guarda 7 días). */
export const DEFAULT_MAX_AGE_HOURS = 24;
/** Resultados que pide a `search` (los extractos se puntúan todos; las páginas se leen de a una). */
export const SEARCH_RESULTS = 8;
/** Páginas que se leen como máximo cuando ningún extracto responde (de a una, empezando por la del mejor extracto). Sin juez se leen las 3 primeras a la vez. */
export const DEFAULT_PAGES = 3;
/**
 * Con modelo: probabilidad desde la que un fragmento responde (`found`) o responde en parte (`partial`). `found` en 0,5 y no en 0,6: en los datasets del juez (84 fragmentos) rinde igual
 * o un error menos (6 contra 7) y, medido con 0,45, no cambia; por debajo de 0,1 casi no hay fragmentos que respondan (3 %) y por encima de 0,9 responden el 91 %.
 */
export const JUDGE_FOUND = 0.5;
export const JUDGE_PARTIAL = 0.3;
/** Sin modelo (o si falla): fracción de las palabras de la pregunta que debe tener el fragmento. Coincidir en palabras no es responder: sin modelo el estado no pasa de `partial`. */
export const COVERAGE_PARTIAL = 0.34;
/** Fragmentos que se devuelven como máximo, y caracteres que ocupan entre todos. */
export const RETURN_MAX = 4;
export const PASSAGES_BUDGET = 1700;
export const DEFAULT_TIMEOUT_MS = 150_000;
export const DEFAULT_JUDGE_TIMEOUT_MS = TIMEOUT_DEFAULTS.webJudgeMs;
export const SAFETY_MARGIN_MS = FIXED_TIMEOUTS.safetyMarginMs;
/** Tiempo que debe quedar para el reintento sin filtros y para el modelo. */
export const RETRY_NEEDS_MS = 30_000;
export const JUDGE_NEEDS_MS = 15_000;
export const SOURCES_LISTED = 5;
/** Extractos que se devuelven cuando ya responden (de fuentes distintas, con su fecha), y fragmentos de la página que responde. */
export const SNIPPET_RETURN_MAX = 3;
export const PAGE_RETURN_MAX = 3;
/** Fragmentos de una página que se puntúan. */
export const PAGE_CANDIDATES = 6;
/**
 * Último recurso con una página que Free Search cortó (~50 000 caracteres): leer el resto con `read_doc` por tramos, a la vez (el documento completo sigue en su caché), y
 * puntuar más fragmentos. Solo corre cuando ya se iba a devolver `partial` o `not_found` con esa página cortada, así que no le suma latencia a lo que hoy responde.
 */
export const FULL_READ_WINDOW = 50_000;
export const FULL_READ_MAX_WINDOWS = 12;
export const FULL_READ_NEEDS_MS = 45_000;
export const FULL_PAGE_CANDIDATES = 12;
export const TRACE_RAW_MAX = 20_000;

export type State = "found" | "partial" | "not_found" | "no_results";

// Solo el esquema (tipos, enums y límites): el criterio de cada herramienta y la ayuda de sus parámetros que lee el modelo están en `core/tools/catalog/`.
export const TOOL: ProviderTool = {
  name: WEB_SEARCH,
  // Las descripciones son las del manifiesto (`web_search` en `core/tools/catalog/web.ts`), que es la que ve el modelo: se mantienen iguales. Los límites son los de `parseArgs`.
  inputSchema: {
    type: "object",
    properties: {
      need: { type: "string", maxLength: MAX_NEED_CHARS },
      urls: { type: "array", maxItems: MAX_URLS, items: { type: "string", maxLength: MAX_URL_CHARS } },
      freshness: { type: "string", enum: [...FRESHNESS] },
      domains: { type: "array", maxItems: MAX_DOMAINS, items: { type: "string" } },
    },
    required: ["need"],
    additionalProperties: false,
  },
};

export const DOWNLOAD_TOOL: ProviderTool = {
  name: DOWNLOAD_FILE,
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string" },
      destination: { type: "string" },
      folder: { type: "string" },
      filename: { type: "string" },
      overwrite: { type: "boolean" },
      maxBytes: { type: "integer" },
      timeoutMs: { type: "integer" },
    },
    required: ["url"],
    additionalProperties: false,
  },
};

/** Cómo dice Free Search que la búsqueda no encontró nada (lo informa como error de herramienta). */
