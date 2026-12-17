/**
 * eval-decision/summary.ts — Resumen de todas las etapas: prod y la mejor variante de cada una, con el acierto por dev, holdout y cada carpeta de datos.
 *
 * La mejor variante se elige por su acierto en dev (desempata el costo): elegirla mirando holdout lo dejaría de ser. Las carpetas salen de los casos
 * (`real`, `synthetic` y cada carpeta extra, como `GH`), así que una carpeta nueva aparece sola.
 */

import { POINTS } from "./points.ts";
import { metricsOf, type Run, splitOf } from "./runner.ts";
import type { Case, PointId } from "./types.ts";

export interface Cell {
  readonly right: number;
  readonly n: number;
  readonly cost: number;
}

export interface RecipeSummary {
  readonly name: string;
  /** `total`, `dev`, `holdout` y una por carpeta. */
  readonly cells: Readonly<Record<string, Cell>>;
}

export interface PointSummary {
  readonly point: PointId;
  readonly recipes: readonly RecipeSummary[];
  /** La mejor variante (sin contar prod) por acierto en dev; null si el punto no tiene otras. */
  readonly best: string | null;
}

export const folderOf = (c: Case): string => c.folder ?? c.source ?? "real";

/** Las columnas del resumen: total, dev, holdout y las carpetas que aparecen en los casos (real y synthetic primero). */
export function columnsOf(folders: Iterable<string>, hold = false): string[] {
  const order = (f: string) => (f === "real" ? 0 : f === "synthetic" ? 1 : 2);
  const fs = [...new Set(folders)].filter((f) => f !== "hold").sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  return ["total", "dev", "holdout", ...fs, ...(hold ? ["hold"] : [])];
}

const rate = (c: Cell | undefined): number => (c === undefined || c.n === 0 ? -1 : c.right / c.n);

/**
 * `scope`: los casos que cuentan en total, dev, holdout y las carpetas (por defecto, todos). `hold`: los casos de control (`pools.ts`); si se pasa, la columna `hold`
 * dice cuántos conserva cada receta.
 */
export interface SummaryScope {
  readonly scope?: (c: Case) => boolean;
  readonly hold?: (c: Case) => boolean;
}

export function summarizePoint(point: PointId, runs: readonly Run[], truth: (c: Case) => readonly string[] | null, opts: SummaryScope = {}): PointSummary {
  const p = POINTS[point];
  const inScope = opts.scope ?? (() => true);
  const recipes = runs.map((run) => {
    const scoped = run.rows.filter((r) => inScope(r.c));
    const groups = new Map<string, Run["rows"][number][]>([["total", scoped]]);
    for (const r of scoped) {
      for (const k of [splitOf(r.c), folderOf(r.c)]) groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    if (opts.hold !== undefined) groups.set("hold", run.rows.filter((r) => opts.hold?.(r.c)));
    const cells: Record<string, Cell> = {};
    for (const [k, rows] of groups) {
      const m = metricsOf(p, rows, truth);
      cells[k] = { right: m.right, n: m.n, cost: m.cost };
    }
    return { name: run.recipe.name, cells };
  });
  const others = recipes.filter((r) => r.name !== "prod");
  const best =
    others.length === 0
      ? null
      : [...others].sort((a, b) => rate(b.cells.dev) - rate(a.cells.dev) || (a.cells.dev?.cost ?? 0) - (b.cells.dev?.cost ?? 0) || a.name.localeCompare(b.name))[0].name;
  return { point, recipes, best };
}

const pct = (c: Cell | undefined): string => (c === undefined || c.n === 0 ? "—" : `${Math.round((100 * c.right) / c.n)} % (${c.right}/${c.n})`);

function delta(best: Cell | undefined, prod: Cell | undefined): string {
  if (best === undefined || prod === undefined || best.n === 0 || prod.n === 0) return "—";
  const d = Math.round(100 * (best.right / best.n - prod.right / prod.n));
  return d > 0 ? `+${d}` : String(d);
}

/** El resumen en Markdown: una tabla con prod y la mejor de cada etapa y, debajo, todas las variantes de cada etapa. */
export function renderSummary(points: readonly PointSummary[], meta: { model: string; filter: string }): string {
  const folders = new Set<string>();
  let hold = false;
  for (const s of points) for (const r of s.recipes) for (const k of Object.keys(r.cells)) if (k === "hold") hold = true; else if (!["total", "dev", "holdout"].includes(k)) folders.add(k);
  const cols = columnsOf(folders, hold);
  const head = (first: string[]) => [`| ${[...first, ...cols].join(" | ")} |`, `|${[...first, ...cols].map(() => "---").join("|")}|`];
  const out: string[] = [
    "# Resumen de las etapas de decisión",
    "",
    `Modelo: ${meta.model} · casos: ${meta.filter} · acierto = aciertos / casos etiquetados (una duda no es acierto).`,
    "La mejor variante se elige por su acierto en **dev**; **holdout** es la confirmación. Δ = puntos sobre prod.",
    ...(hold ? ["**hold**: casos de control que acertaban todas las recetas al clasificarlos (`pools`); una variante no debería perder ninguno. No entran en las demás columnas.", ""] : []),
    "",
    ...head(["Etapa", "Variante", "Δ dev", "Δ holdout"]),
  ];
  for (const s of points) {
    const prod = s.recipes.find((r) => r.name === "prod");
    const best = s.recipes.find((r) => r.name === s.best);
    if (prod) out.push(`| ${s.point} | prod | | | ${cols.map((k) => pct(prod.cells[k])).join(" | ")} |`);
    const beats = best !== undefined && prod !== undefined && rate(best.cells.dev) > rate(prod.cells.dev);
    if (best) out.push(`| | **${best.name}**${beats ? "" : " (no supera a prod en dev)"} | ${delta(best.cells.dev, prod?.cells.dev)} | ${delta(best.cells.holdout, prod?.cells.holdout)} | ${cols.map((k) => pct(best.cells[k])).join(" | ")} |`);
  }
  out.push("", "## Todas las variantes", "");
  for (const s of points) {
    out.push(`### ${s.point}`, "", ...head(["Variante"]));
    for (const r of s.recipes) out.push(`| ${r.name === s.best ? `**${r.name}**` : r.name} | ${cols.map((k) => pct(r.cells[k])).join(" | ")} |`);
    out.push("");
  }
  return out.join("\n");
}
