/**
 * eval-decision/coverage.ts — ¿Hay casos para cada opción que ROOT puede elegir en cada punto?
 *
 * Una opción sin casos no se mide: una variante puede romperla y el eval no lo ve. Las opciones salen de ROOT, no de los casos: las rutas de `EXECUTABLE_ROUTES`, las
 * herramientas del catálogo que D2 puede ofrecer (`SYSTEM_TOOL_MANIFEST` sin las internas) y, en los demás puntos, las etiquetas del contrato (`points.ts`).
 * Una herramienta que es la única de su ruta no cuenta: D2 la recibe sola y no hay nada que elegir.
 */

import { SYSTEM_TOOL_MANIFEST } from "../src/core/tools/catalog/index.ts";
import { EXECUTABLE_ROUTES } from "../src/core/types/routes.ts";
import { POINTS } from "./points.ts";
import type { PoolRow } from "./pools.ts";
import { splitOf } from "./runner.ts";
import type { Case, Label, PointId } from "./types.ts";

/** Mínimo de casos etiquetados por opción, y de ellos cuántos en holdout, para que la opción se considere medida. */
export const MIN_CASES = 4;
export const MIN_HOLDOUT = 1;

/** Herramientas que D2 elige de verdad: no internas y con al menos otra en su ruta. */
export function d2Tools(): string[] {
  const visible = SYSTEM_TOOL_MANIFEST.filter((t) => !t.internal);
  const perRoute = new Map<string, number>();
  for (const t of visible) perRoute.set(t.route, (perRoute.get(t.route) ?? 0) + 1);
  return visible.filter((t) => (perRoute.get(t.route) ?? 0) > 1).map((t) => t.name);
}

/** Las opciones de ROOT en un punto. */
export function optionsOf(point: PointId): readonly string[] {
  if (point === "route") return EXECUTABLE_ROUTES;
  if (point === "tool") return d2Tools();
  return POINTS[point].labels({ options: [] } as unknown as Case);
}

export interface OptionCoverage {
  readonly option: string;
  readonly real: number;
  readonly synthetic: number;
  readonly dev: number;
  readonly holdout: number;
  readonly foco: number;
  readonly hold: number;
  /** null si alcanza; si no, por qué falta. */
  readonly gap: string | null;
}

/** Casos etiquetados por opción correcta (la primera aceptable), con su origen, conjunto y pool. */
export function coverageOf(point: PointId, cases: readonly Case[], labels: ReadonlyMap<string, Label>, pools: ReadonlyMap<string, PoolRow>): OptionCoverage[] {
  const count = new Map<string, { real: number; synthetic: number; dev: number; holdout: number; foco: number; hold: number }>();
  for (const c of cases) {
    const l = labels.get(c.id);
    if (l === undefined || l.ambiguous || l.label === null || l.source === "proposal") continue;
    const k = count.get(l.label) ?? { real: 0, synthetic: 0, dev: 0, holdout: 0, foco: 0, hold: 0 };
    k[c.source === "real" ? "real" : "synthetic"]++;
    k[splitOf(c)]++;
    k[pools.get(c.id)?.pool ?? "foco"]++;
    count.set(l.label, k);
  }
  return [...new Set([...optionsOf(point), ...count.keys()])].map((option) => {
    const k = count.get(option) ?? { real: 0, synthetic: 0, dev: 0, holdout: 0, foco: 0, hold: 0 };
    const n = k.dev + k.holdout;
    const gap = n === 0 ? "sin casos" : n < MIN_CASES ? `pocos (${n} < ${MIN_CASES})` : k.holdout < MIN_HOLDOUT ? "sin holdout" : null;
    return { option, ...k, gap };
  });
}
