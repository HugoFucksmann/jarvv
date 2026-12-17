/**
 * eval-decision/pools.ts — Qué casos sirven para comparar variantes: `foco` (alguna receta falla o duda) y `hold` (todas las recetas aciertan).
 *
 * Un caso que aciertan prod y todas las variantes no distingue a nadie: mezclado con los demás, solo infla el acierto de todas por igual y achica las diferencias.
 * Esos casos quedan aparte en `hold`, como control: una variante nueva no debería perder ninguno. Los demás forman `foco`, el conjunto donde se ajusta.
 *
 * La clasificación se congela en `data/pools/<punto>.jsonl` con las recetas que la decidieron. Si se recalculara en cada corrida, cada variante nueva que falle un
 * caso de `hold` lo pasaría solo a `foco` y la regresión no se vería. `pools` clasifica solo los casos nuevos o con la etiqueta cambiada; `--refresh` reclasifica todo
 * (por ejemplo, después de pasar una variante a ROOT o de agregar recetas que cambian el panorama).
 *
 * Un caso etiquetado que todavía no tiene fila (recién agregado) cuenta como `foco`: es mejor mirarlo de más que esconderlo.
 */

import { join } from "node:path";
import type { Row, Run } from "./runner.ts";
import { DATA_DIR, readJsonl, writeText } from "./store.ts";
import type { Case, Label, PointId } from "./types.ts";

export const POOLS = ["foco", "hold"] as const;
export type Pool = (typeof POOLS)[number];

export interface PoolRow {
  readonly id: string;
  readonly pool: Pool;
  /** Recetas que acertaron, de `of`. */
  readonly passed: number;
  readonly of: number;
  /** Las recetas que fallaron o dudaron (vacío en `hold`). */
  readonly failedBy: readonly string[];
  /** `at` de la etiqueta con que se clasificó: si la etiqueta cambia, el caso se reclasifica. */
  readonly labelAt: string;
  readonly at: string;
}

export const isPool = (s: string): s is Pool => (POOLS as readonly string[]).includes(s);

export const poolsFile = (point: PointId, dir = join(DATA_DIR, "pools")): string => join(dir, `${point}.jsonl`);

export function loadPools(point: PointId, dir?: string): Map<string, PoolRow> {
  return new Map(readJsonl<PoolRow>(poolsFile(point, dir)).map((r) => [r.id, r]));
}

/** El conjunto de un caso para filtrar: el de su fila, o `foco` si todavía no se clasificó. */
export const poolOf = (pools: ReadonlyMap<string, PoolRow>, c: Case): Pool => pools.get(c.id)?.pool ?? "foco";

/**
 * El conjunto de un caso con las filas de cada receta, o null si a alguna receta le falta la respuesta (no se puede decir que todas aciertan). Una duda no es acierto.
 */
export function classify(rows: readonly { readonly recipe: string; readonly row: Row | undefined }[], want: readonly string[]): Omit<PoolRow, "id" | "labelAt" | "at"> | null {
  const failedBy: string[] = [];
  for (const { recipe, row } of rows) {
    if (row === undefined || row.error !== null || row.outcome === null) return null;
    if (!want.includes(row.outcome)) failedBy.push(recipe);
  }
  return { pool: failedBy.length === 0 ? "hold" : "foco", passed: rows.length - failedBy.length, of: rows.length, failedBy };
}

/**
 * Clasifica los casos etiquetados de un punto con las corridas de todas sus recetas. Conserva la fila de los que ya la tenían con la misma etiqueta; con `refresh`,
 * reclasifica todos. Devuelve las filas vigentes, cuántas cambiaron de conjunto y cuántos casos quedaron sin clasificar por falta de respuestas.
 */
export function assignPools(
  point: PointId,
  cases: readonly Case[],
  labels: ReadonlyMap<string, Label>,
  truth: (c: Case) => readonly string[] | null,
  runs: readonly Run[],
  opts: { refresh: boolean; dir?: string },
): { rows: PoolRow[]; changed: number; missing: number } {
  const old = loadPools(point, opts.dir);
  const byRecipe = runs.map((run) => ({ recipe: run.recipe.name, rows: new Map(run.rows.map((r) => [r.c.id, r])) }));
  const rows: PoolRow[] = [];
  let changed = 0;
  let missing = 0;
  const at = new Date().toISOString();
  for (const c of cases) {
    const want = truth(c);
    if (want === null) continue;
    const labelAt = labels.get(c.id)?.at ?? "";
    const prev = old.get(c.id);
    if (!opts.refresh && prev !== undefined && prev.labelAt === labelAt) {
      rows.push(prev);
      continue;
    }
    const k = classify(
      byRecipe.map((b) => ({ recipe: b.recipe, row: b.rows.get(c.id) })),
      want,
    );
    if (k === null) {
      missing++;
      if (prev !== undefined) rows.push(prev);
      continue;
    }
    const row: PoolRow = { id: c.id, ...k, labelAt, at };
    if (prev === undefined || prev.pool !== row.pool) changed++;
    rows.push(row);
  }
  writeText(poolsFile(point, opts.dir), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  return { rows, changed, missing };
}
