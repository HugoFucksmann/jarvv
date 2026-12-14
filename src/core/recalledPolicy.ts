/**
 * JARVIS Core — Registro de política de fuentes para `recalled`.
 *
 * La confianza y visibilidad de cada aporte se derivan de su `source` en esta tabla única,
 * nunca se guardan por entrada ni las declara el proveedor externo.
 */

import { BUDGET } from "./budget.ts";
import type { RecalledFilterOptions, RecalledSource } from "./ctx/index.ts";

type RecalledTrust = "user" | "assistant_history" | "system";
type RecalledViewConsumer = "forArgs" | "forFinal" | "forPending";

interface RecalledSourcePolicy {
  readonly trust: RecalledTrust;
  readonly views: readonly RecalledViewConsumer[];
  readonly maxPerPrompt: number;
  readonly precheckSource: boolean;
}

export const RECALLED_SOURCE_POLICY: Readonly<Record<RecalledSource, RecalledSourcePolicy>> = {
  user_memory: {
    trust: "user",
    views: ["forArgs", "forFinal"],
    maxPerPrompt: BUDGET.caps.recalled,
    precheckSource: true,
  },
  thread: {
    trust: "assistant_history",
    views: ["forArgs", "forFinal"],
    maxPerPrompt: 2,
    precheckSource: true,
  },
  // Lo que el código sabe de esta PC y el modelo no (la carpeta personal y las carpetas conocidas, con su ruta real): lo ve la generación de argumentos, que arma rutas. Sin otras
  // vistas: ni los pendientes ni la respuesta final lo necesitan. No es origen del pre-chequeo: este ya compara contra el entorno completo (`UserEnvironment`).
  environment: {
    trust: "system",
    views: ["forArgs"],
    maxPerPrompt: 4,
    precheckSource: false,
  },
  // Entidades de tareas anteriores de la sesión (doc de rediseño 05 §5): archivos, carpetas, URL, hallazgos, procesos y la respuesta. Las escribió ROOT (o vienen de la web):
  // historial, no palabra del usuario. Las ven los argumentos y la respuesta final (los pendientes ven el hilo), y cuentan para el pre-chequeo con su etiqueta de taint
  // (`precheck/sources.ts`).
  session: {
    trust: "assistant_history",
    views: ["forArgs", "forFinal"],
    maxPerPrompt: 12,
    precheckSource: true,
  },
};

const ALL_SOURCES = Object.keys(RECALLED_SOURCE_POLICY) as RecalledSource[];

/** Filtro de `recalled` para una vista según el registro de políticas. */
export function recalledFilterFor(view: RecalledViewConsumer): RecalledFilterOptions {
  const sources: RecalledSource[] = [];
  const maxBySource: Partial<Record<RecalledSource, number>> = {};
  for (const source of ALL_SOURCES) {
    const policy = RECALLED_SOURCE_POLICY[source];
    if (!policy.views.includes(view)) continue;
    sources.push(source);
    maxBySource[source] = policy.maxPerPrompt;
  }
  return { sources, maxBySource };
}

/** ¿Esta fuente de `recalled` es válida como origen para el pre-chequeo determinista? */
export function isPrecheckSource(source: RecalledSource): boolean {
  return RECALLED_SOURCE_POLICY[source].precheckSource;
}
