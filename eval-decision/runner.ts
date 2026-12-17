/**
 * eval-decision/runner.ts — Corre recetas sobre casos y mide la decisión final de ROOT.
 *
 * Una consulta por caso y receta (todas las preguntas de la receta van juntas, con el estado del caso). Las respuestas se guardan en caché por modelo, estado y
 * preguntas: cambiar solo `combine` o las zonas no vuelve a llamar al modelo, y el barrido de umbrales trabaja sobre las señales ya calculadas.
 */

import { createHash } from "node:crypto";
import { join } from "node:path";
import { createDecisionClient } from "../eval/core/client/decision.ts";
import { POINTS, zonesWith } from "./points.ts";
import { appendJsonl, CACHE_DIR, readJsonl } from "./store.ts";
import type { Answers, Case, Label, Point, Questions, Recipe, Signals, Zones } from "./types.ts";

// ───────────────────────── Modelo y caché ─────────────────────────

export interface Asker {
  readonly model: string;
  /** Respuestas a las preguntas con el estado; `cached` si no llamó al modelo. */
  ask(state: string, questions: Questions): Promise<AskResult>;
}

export type AskResult =
  | { readonly ok: true; readonly answers: Answers; readonly cached: boolean; readonly ms: number; readonly tokens: number }
  | { readonly ok: false; readonly error: string };

interface CacheRow {
  key: string;
  answers: Answers;
  ms: number;
  tokens: number;
}

const cacheKey = (model: string, state: string, questions: unknown): string =>
  createHash("sha1").update(`${model}\n${state}\n${JSON.stringify(questions)}`).digest("hex");

/** El servidor de decisión real, con caché en `cache/<modelo>.jsonl`. */
export function decisionAsker(opts: { url: string; model: string; timeoutMs: number; cacheDir?: string }): Asker {
  const client = createDecisionClient({ url: opts.url, model: opts.model });
  const file = join(opts.cacheDir ?? CACHE_DIR, `${opts.model.replace(/[^\w.-]+/g, "_")}.jsonl`);
  const cache = new Map(readJsonl<CacheRow>(file).map((r) => [r.key, r]));
  return {
    model: opts.model,
    async ask(state, questions) {
      const key = cacheKey(opts.model, state, questions);
      const hit = cache.get(key);
      if (hit) return { ok: true, answers: hit.answers, cached: true, ms: hit.ms, tokens: hit.tokens };
      const res = await client.call({ type: "decision", state, questions }, opts.timeoutMs);
      if (!res.ok) return { ok: false, error: res.error };
      let answers: Answers;
      try {
        answers = (JSON.parse(res.rawOutput) as { answers: Answers }).answers;
      } catch {
        return { ok: false, error: "respuesta no JSON" };
      }
      if (answers === undefined || answers === null) return { ok: false, error: "respuesta sin answers" };
      const row: CacheRow = { key, answers, ms: res.durationMs, tokens: res.tokens.prompt };
      cache.set(key, row);
      appendJsonl(file, [row]);
      return { ok: true, answers, cached: false, ms: res.durationMs, tokens: res.tokens.prompt };
    },
  };
}

// ───────────────────────── Corrida ─────────────────────────

export interface Row {
  readonly c: Case;
  readonly signals: Signals | null;
  readonly outcome: string | null;
  readonly error: string | null;
  readonly ms: number;
  readonly tokens: number;
  readonly cached: boolean;
}

export interface Run {
  readonly recipe: Recipe;
  readonly zones: Zones;
  readonly rows: readonly Row[];
}

export async function runRecipe(recipe: Recipe, cases: readonly Case[], asker: Asker, onProgress?: (done: number) => void): Promise<Run> {
  const point = POINTS[recipe.point];
  const zones = zonesWith(point, recipe.zones);
  const rows: Row[] = [];
  for (const c of cases) {
    const questions = recipe.questions(c);
    const res = await asker.ask(c.state, questions);
    if (!res.ok) {
      rows.push({ c, signals: null, outcome: null, error: res.error, ms: 0, tokens: 0, cached: false });
    } else {
      const signals = recipe.combine ? recipe.combine(res.answers, c) : point.prodSignals(res.answers, c);
      rows.push({ c, signals, outcome: point.decide(signals, zones, c), error: null, ms: res.ms, tokens: res.tokens, cached: res.cached });
    }
    onProgress?.(rows.length);
  }
  return { recipe, zones, rows };
}

// ───────────────────────── Etiquetas y conjuntos ─────────────────────────

/** Dev o holdout por tarea: ~30 % de las tareas, fijas por su id, quedan para confirmar (doc 10 §7). */
/** El conjunto del caso: el de su carpeta; sin carpeta (un caso recién extraído), por tarea, así todos los casos de una tarea caen del mismo lado. */
export function splitOf(c: Case): "dev" | "holdout" {
  if (c.split !== undefined) return c.split;
  const h = createHash("sha1").update(c.origin.taskId).digest()[0];
  return h % 10 < 3 ? "holdout" : "dev";
}

/** Lo correcto para un caso: las etiquetas aceptables, o null si no puntúa (sin etiqueta, ambiguo, o propuesta sin `useProposals`). */
export function truthOf(c: Case, labels: ReadonlyMap<string, Label>, useProposals: boolean): readonly string[] | null {
  const l = labels.get(c.id);
  if (l !== undefined) {
    if (l.ambiguous || l.label === null) return null;
    return l.accept && l.accept.length > 0 ? l.accept : [l.label];
  }
  if (useProposals && c.proposal?.label) return [c.proposal.label];
  return null;
}

// ───────────────────────── Métricas ─────────────────────────

export interface PerLabel {
  /** Casos cuya respuesta correcta es esta opción. */
  readonly n: number;
  /** De esos, cuántos terminaron en esta opción. */
  readonly hit: number;
  /** Casos que terminaron en esta opción. */
  readonly chosen: number;
  /** De esos, cuántos eran correctos. */
  readonly chosenRight: number;
}

export interface Metrics {
  readonly n: number;
  readonly right: number;
  readonly wrong: number;
  readonly doubt: number;
  readonly errors: number;
  readonly cost: number;
  readonly perLabel: Readonly<Record<string, PerLabel>>;
  /** Confusión: `want -> got -> cantidad`. */
  readonly confusion: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly msMean: number;
  readonly tokensMean: number;
}

/** Costo de una duda (escalar o preguntar): no es un error, pero cuesta una consulta más. */
export const DOUBT_COST = 0.5;

/** Las métricas de una corrida sobre los casos con etiqueta. `outcomeOf` permite recalcular la decisión con otras zonas sin llamar al modelo. */
export function metricsOf(
  point: Point,
  rows: readonly Row[],
  truth: (c: Case) => readonly string[] | null,
  outcomeOf: (r: Row) => string | null = (r) => r.outcome,
): Metrics {
  let n = 0, right = 0, wrong = 0, doubt = 0, errors = 0, cost = 0, ms = 0, tokens = 0;
  const per: Record<string, { n: number; hit: number; chosen: number; chosenRight: number }> = {};
  const confusion: Record<string, Record<string, number>> = {};
  const slot = (k: string) => (per[k] ??= { n: 0, hit: 0, chosen: 0, chosenRight: 0 });
  for (const r of rows) {
    const t = truth(r.c);
    if (t === null) continue;
    n++;
    const want = t[0];
    slot(want).n++;
    const got = r.error === null ? outcomeOf(r) : null;
    if (got === null) {
      errors++;
      cost += 1;
      continue;
    }
    ms += r.ms;
    tokens += r.tokens;
    (confusion[want] ??= {})[got] = (confusion[want]?.[got] ?? 0) + 1;
    if (point.doubtOutcomes.includes(got)) {
      doubt++;
      cost += DOUBT_COST;
      continue;
    }
    slot(got).chosen++;
    if (t.includes(got)) {
      right++;
      slot(want).hit++;
      slot(got).chosenRight++;
    } else {
      wrong++;
      cost += point.cost(want, got);
    }
  }
  const answered = n - errors;
  return {
    n,
    right,
    wrong,
    doubt,
    errors,
    cost,
    perLabel: per,
    confusion,
    msMean: answered > 0 ? ms / answered : 0,
    tokensMean: answered > 0 ? tokens / answered : 0,
  };
}

// ───────────────────────── Barrido de umbrales ─────────────────────────

export interface SweepResult {
  readonly signal: string;
  readonly current: number;
  readonly best: { readonly accept: number; readonly reject: number; readonly cost: number; readonly right: number; readonly wrong: number; readonly doubt: number };
  readonly currentCost: number;
}

/** Cortes que prueba el barrido. */
const GRID = Array.from({ length: 19 }, (_, i) => Math.round((0.05 + i * 0.05) * 100) / 100).concat([0.01, 0.02, 0.98, 0.99]).sort((a, b) => a - b);

/**
 * Para cada señal con zona: el mejor par (reject, accept) de la grilla dejando las demás como están, sin llamar al modelo. La zona actual es la primera candidata y un
 * empate lo gana la más cercana a ella: moverla sin ganar nada no se recomienda. Si la zona no tiene duda (`inBand` acepta o rechaza), solo un borde decide (el de
 * arriba si la duda rechaza, el de abajo si acepta): se barre ese y el otro se arrastra para que la zona siga válida.
 */
export function sweep(point: Point, run: Run, truth: (c: Case) => readonly string[] | null): SweepResult[] {
  const out: SweepResult[] = [];
  for (const [signal, zone] of Object.entries(run.zones)) {
    const decideWith = (z: Zones) => (r: Row) => (r.signals === null ? null : point.decide(r.signals, z, r.c));
    const currentCost = metricsOf(point, run.rows, truth, decideWith(run.zones)).cost;
    const candidates: { accept: number; reject: number }[] = [{ accept: zone.accept, reject: zone.reject }];
    for (const cut of GRID) {
      if (zone.inBand === "reject") candidates.push({ accept: cut, reject: Math.min(zone.reject, cut) });
      else if (zone.inBand === "accept") candidates.push({ accept: Math.max(zone.accept, cut), reject: cut });
      else for (const reject of GRID) if (reject <= cut) candidates.push({ accept: cut, reject });
    }
    let best: SweepResult["best"] | null = null;
    let bestDist = Infinity;
    for (const { accept, reject } of candidates) {
      const z = { ...run.zones, [signal]: { ...zone, accept, reject } };
      const m = metricsOf(point, run.rows, truth, decideWith(z));
      const dist = Math.abs(accept - zone.accept) + Math.abs(reject - zone.reject);
      if (best === null || m.cost < best.cost - 1e-9 || (Math.abs(m.cost - best.cost) < 1e-9 && dist < bestDist)) {
        best = { accept, reject, cost: m.cost, right: m.right, wrong: m.wrong, doubt: m.doubt };
        bestDist = dist;
      }
    }
    if (best !== null) out.push({ signal, current: zone.accept, best, currentCost });
  }
  return out;
}
