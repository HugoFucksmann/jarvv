/**
 * JARVIS Core — Caché de respuestas del modelo de decisión entre tareas (doc de rediseño 04 §5).
 *
 * El modelo de decisión responde a temperatura 0 y es determinista (diferencia 0,000 entre repeticiones medida en el eval): la misma consulta da la misma respuesta. La clave es
 * un hash de la URL, el modelo y el texto exacto de la consulta (estado y preguntas), así que se invalida sola al cambiar el modelo o cualquier prompt. Solo guarda respuestas que
 * pasaron la validación. Vive en memoria mientras vive el proceso: no se escribe a disco, para no servir respuestas viejas si se actualizan los pesos del modelo con el mismo nombre.
 *
 * La memoria por tarea de `engine/shared/env.ts` (`memoizeDecision`) sigue: evita además repetir el evento en la traza dentro de una tarea.
 */

import { createHash } from "node:crypto";
import type { DecisionAnswer } from "../types/decision.ts";

export interface CachedDecision {
  readonly answers: Readonly<Record<string, DecisionAnswer>>;
  readonly rawOutput: string;
}

export interface DecisionCacheOptions {
  /** Entradas como máximo; al pasarse sale la usada hace más tiempo. */
  readonly maxEntries?: number;
}

export class DecisionCache {
  private readonly entries = new Map<string, CachedDecision>();
  private readonly maxEntries: number;
  hits = 0;
  misses = 0;

  constructor(options: DecisionCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 1000);
  }

  /** Clave de una consulta: URL, modelo y el payload `{ state, questions }` serializado. */
  static keyOf(url: string, model: string, payload: unknown): string {
    return createHash("sha256").update(`${url}\u0000${model}\u0000${JSON.stringify(payload)}`).digest("hex");
  }

  get(key: string): CachedDecision | undefined {
    const found = this.entries.get(key);
    if (found === undefined) {
      this.misses++;
      return undefined;
    }
    // Uso reciente: vuelve al final del orden de inserción.
    this.entries.delete(key);
    this.entries.set(key, found);
    this.hits++;
    return { answers: structuredClone(found.answers), rawOutput: found.rawOutput };
  }

  set(key: string, value: CachedDecision): void {
    this.entries.delete(key);
    this.entries.set(key, { answers: structuredClone(value.answers), rawOutput: value.rawOutput });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
