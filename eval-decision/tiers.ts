/**
 * eval-decision/tiers.ts — Conjuntos por dificultad: regresión (prod acierta con margen), difíciles (acierta por poco) y fallas (se equivoca).
 *
 * - **regresion**: una variante no debería perder ninguno. El margen exigido (0,9 a la opción correcta en D1/D2; 0,2 entre cada señal y su corte en los puntos sí/no)
 *   está muy por encima del ruido del modelo (~0,03), así que un caso no cambia de conjunto por azar.
 * - **dificil**: prod acierta cerca del corte; mide si una variante gana seguridad.
 * - **falla**: prod se equivoca o duda; mide cuánto mejora una variante.
 *
 * La clasificación se congela en `data/tiers/<punto>.jsonl`: si se recalculara en cada corrida, al pasar una variante a ROOT los difíciles que ahora acierta pasarían
 * solos a fáciles y la comparación se movería sin avisar. `tiers` clasifica solo los casos nuevos o con la etiqueta cambiada; `--refresh` reclasifica todo (después de
 * promover una variante, con sus respuestas: `--from=<receta>`).
 */

import { join } from "node:path";
import { POINTS, verdictOf } from "./points.ts";
import { DATA_DIR, readJsonl, writeText } from "./store.ts";
import type { Case, Label, PointId, Signals, Zones } from "./types.ts";

export const TIERS = ["regresion", "dificil", "falla"] as const;
export type Tier = (typeof TIERS)[number];

/** Probabilidad mínima de la opción correcta para que un caso de D1/D2 sea de regresión. */
export const EASY_CHOICE = 0.9;
/** Distancia mínima entre cada señal y el borde de su zona (del lado correcto) para que un caso sí/no sea de regresión. */
export const EASY_BINARY = 0.2;

export interface TierRow {
  readonly id: string;
  readonly tier: Tier;
  /** El margen con que acertó (0 si falló). */
  readonly margin: number;
  /** De qué respuestas salió: `captura` (las de la traza) o el nombre de una receta. */
  readonly from: string;
  /** `at` de la etiqueta con que se clasificó: si la etiqueta cambia, el caso se reclasifica. */
  readonly labelAt: string;
  readonly at: string;
}

export const isTier = (s: string): s is Tier => (TIERS as readonly string[]).includes(s);

/** Lo correcto según la etiqueta, o null si no puntúa. */
function accepted(label: Label | undefined): readonly string[] | null {
  if (label === undefined || label.ambiguous || label.label === null || label.source === "proposal") return null;
  return label.accept && label.accept.length > 0 ? label.accept : [label.label];
}

/**
 * El conjunto de un caso con estas señales, o null si no tiene etiqueta confirmada. En D1/D2 el margen es la probabilidad de la opción correcta elegida; en los puntos
 * con zonas, la menor distancia entre una señal y el borde de su zona por donde se decidió.
 */
export function tierOf(c: Case, label: Label | undefined, signals: Signals): { tier: Tier; margin: number } | null {
  const want = accepted(label);
  if (want === null) return null;
  const point = POINTS[c.point];
  const margin = marginOf(c, want, signals, point.zones);
  if (margin === null) return { tier: "falla", margin: 0 };
  const easy = Object.keys(point.zones).length === 0 ? margin >= EASY_CHOICE : margin >= EASY_BINARY;
  return { tier: easy ? "regresion" : "dificil", margin };
}

/**
 * Con cuánto margen acierta la decisión (null si no acierta): en D1/D2, la probabilidad de la opción elegida; con zonas, la menor distancia entre una señal y el borde
 * de su zona por donde se decidió. Sirve para ver si una variante gana seguridad en los casos difíciles.
 */
export function marginOf(c: Case, want: readonly string[], signals: Signals, zonesIn: Zones): number | null {
  const point = POINTS[c.point];
  const outcome = point.decide(signals, zonesIn, c);
  if (!want.includes(outcome)) return null;
  const zones = Object.entries(zonesIn);
  let margin: number;
  if (zones.length === 0) {
    margin = signals[outcome] ?? 0;
  } else {
    margin = Math.min(
      ...zones
        .filter(([k]) => Number.isFinite(signals[k]))
        .map(([k, z]) => {
          const v = verdictOf(signals[k], z);
          return v === "accept" ? signals[k] - z.accept : v === "reject" ? z.reject - signals[k] : 0;
        }),
    );
    if (!Number.isFinite(margin)) margin = 0;
  }
  return margin;
}

export const tiersFile = (point: PointId, dir = join(DATA_DIR, "tiers")): string => join(dir, `${point}.jsonl`);

export function loadTiers(point: PointId, dir?: string): Map<string, TierRow> {
  return new Map(readJsonl<TierRow>(tiersFile(point, dir)).map((r) => [r.id, r]));
}

/**
 * Clasifica los casos de un punto. Conserva la clasificación de los que ya la tenían con la misma etiqueta; con `refresh`, reclasifica todos. `signalsOf` da las
 * señales de cada caso (las de la captura o las de una receta). Devuelve las filas vigentes y cuántas cambiaron.
 */
export function assignTiers(
  point: PointId,
  cases: readonly Case[],
  labels: ReadonlyMap<string, Label>,
  signalsOf: (c: Case) => Signals | null,
  opts: { refresh: boolean; from: string; dir?: string },
): { rows: TierRow[]; changed: number; removed: number } {
  const old = loadTiers(point, opts.dir);
  const rows: TierRow[] = [];
  let changed = 0;
  const at = new Date().toISOString();
  for (const c of cases) {
    const label = labels.get(c.id);
    const prev = old.get(c.id);
    if (!opts.refresh && prev !== undefined && label !== undefined && prev.labelAt === label.at) {
      rows.push(prev);
      continue;
    }
    const signals = signalsOf(c);
    const t = signals === null ? null : tierOf(c, label, signals);
    if (t === null) continue;
    const row: TierRow = { id: c.id, tier: t.tier, margin: Math.round(t.margin * 1000) / 1000, from: opts.from, labelAt: label?.at ?? "", at };
    if (prev === undefined || prev.tier !== row.tier) changed++;
    rows.push(row);
  }
  const kept = new Set(rows.map((r) => r.id));
  const removed = [...old.keys()].filter((id) => !kept.has(id)).length;
  writeText(tiersFile(point, opts.dir), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  return { rows, changed, removed };
}
