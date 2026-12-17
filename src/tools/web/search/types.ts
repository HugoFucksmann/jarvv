/** Formas de datos intermedias de `web_search` y las opciones del proveedor. */

import type { UserEnvironment } from "../../../core/environment.ts";
import type { FragmentJudge } from "../../../core/tools/judge.ts";
import type { ToolCallOptions } from "../../../core/tools/provider.ts";
import type { Doc, Material, Source } from "../report.ts";
import type { State } from "./config.ts";

export interface Passage {
  readonly n: number;
  readonly text: string;
  readonly score: number;
  readonly probability?: number;
  /** El extracto del buscador, no texto de la página. */
  readonly snippet?: boolean;
}

export interface Analysis {
  readonly state: State;
  readonly passages: readonly Passage[];
  readonly candidates: number;
  readonly judge: "off" | "used" | "failed";
  readonly judgeMeta: Record<string, unknown>;
}

export interface Gathered {
  readonly material: Material;
  /** Texto completo de lo obtenido (va a la ref). */
  readonly raw: string;
  readonly errors: string[];
  /** Free Search falló por algo que no es "sin resultados" (caída, bloqueo, plazo): con este motivo, no hay datos no es lo mismo que no se pudo buscar. */
  readonly unavailable?: string;
}

export type Host = NonNullable<ToolCallOptions["host"]>;

export interface PageRead {
  readonly page?: { source: Source; doc: Doc };
  readonly text?: string;
  readonly error?: string;
  readonly blocked?: boolean;
}

/** Un fragmento puntuado por el modelo (extracto del buscador o fragmento de página). */
export interface Scored {
  n: number;
  text: string;
  snippet?: boolean;
  score: number;
  p: number;
}


export interface Deadline {
  readonly signal?: AbortSignal;
  readonly deadline: number;
  readonly limitMs: number;
}

export interface WebSearchOptions {
  /** Cliente del modelo de decisión para puntuar fragmentos; se consulta en cada llamada (la configuración puede cambiar). Sin él, solo BM25. */
  readonly judge?: () => FragmentJudge | undefined;
  readonly maxAgeHours?: number;
  /** Páginas que se leen como máximo (entero de 1 a 8, por defecto 3). Una configuración inválida lanza al construir. No se expone al modelo. */
  readonly pages?: number;
  /** La fecha de hoy (el juez la ve para distinguir lo reciente); por defecto, la del sistema. */
  readonly now?: () => Date;
  /** Plazo máximo del modelo en una búsqueda (por defecto 20 s); pasado ese plazo se sigue con el orden léxico. */
  /** Tope de cada consulta al juez (ms), o una función que lo da en cada uso. Por defecto 20 s. */
  readonly judgeTimeoutMs?: number | (() => number);
  /** Carpetas permitidas para el destino de `download_file`, leídas en cada llamada (vacío = sin restricción). */
  readonly allowedDirectories?: () => readonly string[];
  /** Carpetas conocidas del usuario (`downloads`, `home`…) para `download_file`. */
  readonly environment?: () => Promise<UserEnvironment>;
}
