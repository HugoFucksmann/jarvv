/**
 * eval-decision/recipe.ts — Recetas: la de producción, ayudas para escribir otras, el validador y la carga desde `recipes/<punto>/<nombre>.ts`.
 *
 * Una receta solo cambia cómo se pregunta (instrucciones, criterios, tipo, cantidad de preguntas), cómo se combinan las respuestas y las zonas. El estado y las
 * opciones son del caso. El validador comprueba que la receta siempre devuelva lo que ROOT necesita: todas las señales del punto, como números entre 0 y 1.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { POINTS, zonesWith } from "./points.ts";
import { ROOT } from "./store.ts";
import { MAX_TOOL_DESC_CHARS } from "../src/core/types/limits.ts";
import type { Answer, Answers, Case, PointId, Question, Questions, Recipe, Signals } from "./types.ts";

// ───────────────────────── La receta de producción ─────────────────────────

/**
 * `prod`: las preguntas que hizo ROOT en ese caso, sus señales y sus zonas de hoy. Las preguntas son las de la captura: si ROOT cambia un texto después, los casos
 * viejos conservan el de entonces (el reporte avisa si en un punto conviven textos distintos).
 */
export function prodRecipe(point: PointId): Recipe {
  return { point, name: "prod", about: "Las preguntas que hizo ROOT y sus umbrales de hoy.", questions: (c) => structuredClone(c.captured) as Questions };
}

// ───────────────────────── Ayudas para escribir recetas ─────────────────────────

const MARKS = [" [the last attempt on this route failed]", " [FAILED - AVOID]"];

/** La marca de «falló» que ROOT agrega al criterio de una opción (o "" si no tiene). */
export function failedMark(c: Case, option: string, key: string): string {
  const q = c.captured[key];
  if (q === undefined || q.type !== "choice") return "";
  const text = q.criteria[option] ?? "";
  return MARKS.find((m) => text.endsWith(m)) ?? "";
}

/** Las preguntas capturadas con otra instrucción en `key`. */
export function withInstructions(c: Case, key: string, instructions: string, base: Questions = c.captured): Questions {
  const qs = structuredClone(base) as Questions;
  const q = qs[key];
  if (q === undefined) throw new Error(`withInstructions: el caso ${c.id} no tiene la pregunta '${key}'`);
  qs[key] = { ...q, instructions } as Question;
  return qs;
}

/**
 * Las preguntas capturadas con otros criterios en la pregunta `choice` `key`: `texts` da el texto de cada opción que cambia; las ofrecidas que no están conservan el
 * suyo. La marca de «falló» se conserva.
 */
export function withCriteria(c: Case, key: string, texts: Readonly<Record<string, string>>, base: Questions = c.captured): Questions {
  const qs = structuredClone(base) as Questions;
  const q = qs[key];
  if (q === undefined || q.type !== "choice") throw new Error(`withCriteria: '${key}' no es una pregunta choice en ${c.id}`);
  const criteria: Record<string, string> = {};
  for (const o of c.options) criteria[o] = texts[o] !== undefined ? `${texts[o]}${failedMark(c, o, key)}` : q.criteria[o];
  qs[key] = { ...q, criteria };
  return qs;
}

/**
 * El dato de una pregunta por elemento (`item_kind`, `read_relevance`, `dependency`): la instrucción sin su última línea, que es la pregunta. Ahí viaja el ítem, la
 * lectura o el par de ítems; una receta que cambia la pregunta tiene que conservarlo.
 */
export function dataOf(c: Case, key: string): string {
  const q = c.captured[key];
  if (q === undefined) throw new Error(`dataOf: el caso ${c.id} no tiene la pregunta '${key}'`);
  const lines = q.instructions.split("\n");
  return lines.slice(0, -1).join("\n");
}

/** Las preguntas capturadas con otra pregunta (la última línea de la instrucción) en `key`, conservando el dato del elemento. */
export function withLastLine(c: Case, key: string, line: string, base: Questions = c.captured): Questions {
  return withInstructions(c, key, `${dataOf(c, key)}\n${line}`, base);
}

/** Una pregunta sí/no. */
export const noulQ = (instructions: string, criteria?: { true: string; false: string }): Question =>
  criteria === undefined ? { type: "noul", instructions } : { type: "noul", instructions, criteria };

/** La probabilidad del «sí» de una pregunta sí/no (NaN si falta). */
export function noul(a: Answers, key: string): number {
  const x = a[key];
  return x !== undefined && x.type === "noul" ? x.noul : Number.NaN;
}

/** Las probabilidades de una pregunta `choice` o `score` ({} si falta). */
export function probs(a: Answers, key: string): Readonly<Record<string, number>> {
  const x = a[key];
  return x !== undefined && x.type !== "noul" ? x.probabilities : {};
}

/** Normaliza para que sumen 1 (si suman 0, reparte igual). */
export function normalize(s: Signals): Signals {
  const keys = Object.keys(s);
  const total = keys.reduce((t, k) => t + (Number.isFinite(s[k]) ? s[k] : 0), 0);
  return Object.fromEntries(keys.map((k) => [k, total > 0 ? (Number.isFinite(s[k]) ? s[k] : 0) / total : 1 / keys.length]));
}

/** Combinaciones de varias probabilidades de la misma señal. */
export const combine = {
  mean: (ps: readonly number[]): number => ps.reduce((t, p) => t + p, 0) / ps.length,
  product: (ps: readonly number[]): number => ps.reduce((t, p) => t * p, 1),
  min: (ps: readonly number[]): number => Math.min(...ps),
  max: (ps: readonly number[]): number => Math.max(...ps),
  /** Cascada: `gate` es la probabilidad de pasar el filtro; `inner` reparte lo que pasa. */
  cascade: (gate: number, inner: Signals): Signals => Object.fromEntries(Object.entries(inner).map(([k, v]) => [k, gate * v])),
};

// ───────────────────────── Validador ─────────────────────────

/** Una respuesta inventada para probar la receta: reparte igual entre las opciones. */
function fakeAnswer(q: Question): Answer {
  if (q.type === "noul") return { type: "noul", noul: 0.5 };
  const keys = q.type === "choice" ? Object.keys(q.criteria) : q.criteria.map((_, i) => String(i));
  const probabilities = Object.fromEntries(keys.map((k) => [k, 1 / keys.length]));
  return q.type === "choice" ? { type: "choice", choice: keys[0], probabilities } : { type: "score", probabilities };
}

function questionProblem(key: string, q: Question): string | null {
  if (typeof q.instructions !== "string" || q.instructions.trim() === "") return `la pregunta '${key}' no tiene instrucciones`;
  if (q.type === "choice" && Object.keys(q.criteria ?? {}).length < 2) return `la pregunta '${key}' (choice) necesita al menos 2 criterios`;
  if (q.type === "score" && (q.criteria.length < 2 || q.criteria.length > 10)) return `la pregunta '${key}' (score) necesita de 2 a 10 niveles`;
  if (q.type !== "choice" && q.type !== "noul" && q.type !== "score") return `la pregunta '${key}' tiene un tipo desconocido`;
  return null;
}

/**
 * Problemas de la receta sobre los casos dados (vacío = válida): preguntas mal formadas, una receta sin `combine` que no conserva las preguntas de producción, una
 * señal del punto que falta o no está entre 0 y 1, una zona fuera de rango.
 */
export function validateRecipe(recipe: Recipe, cases: readonly Case[]): string[] {
  const problems = new Set<string>();
  const point = POINTS[recipe.point];
  for (const [k, z] of Object.entries(zonesWith(point, recipe.zones))) {
    if (!(z.reject >= 0 && z.accept <= 1 && z.reject <= z.accept)) problems.add(`zona '${k}' inválida: reject ${z.reject}, accept ${z.accept}`);
  }
  for (const c of cases) {
    if (c.point !== recipe.point) {
      problems.add(`el caso ${c.id} es de ${c.point}, la receta de ${recipe.point}`);
      continue;
    }
    let qs: Questions;
    try {
      qs = recipe.questions(c);
    } catch (e) {
      problems.add(`questions() falla: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (Object.keys(qs).length === 0) problems.add("la receta no hace ninguna pregunta");
    // El criterio de una herramienta sale del catálogo de ROOT, que no admite más de MAX_TOOL_DESC_CHARS: una variante más larga no se puede pasar a ROOT.
    const tq = qs.selected_tool;
    if ((recipe.point === "tool" || recipe.point === "tool_switch") && tq?.type === "choice") {
      for (const [name, text] of Object.entries(tq.criteria)) {
        const base = text.replace(/ \[FAILED - AVOID\]$/, "");
        if (base.length > MAX_TOOL_DESC_CHARS) problems.add(`el criterio de '${name}' tiene ${base.length} caracteres: el catálogo de ROOT admite ${MAX_TOOL_DESC_CHARS}`);
      }
    }
    for (const [k, q] of Object.entries(qs)) {
      const p = questionProblem(k, q);
      if (p !== null) problems.add(p);
    }
    if (recipe.combine === undefined) {
      for (const [k, q] of Object.entries(c.captured)) {
        if (qs[k]?.type !== q.type) problems.add(`sin combine(), la receta tiene que conservar la pregunta '${k}' (${q.type}) de producción`);
        else if (q.type === "choice" && qs[k].type === "choice") {
          const want = Object.keys(q.criteria).sort().join(",");
          const got = Object.keys((qs[k] as typeof q).criteria).sort().join(",");
          if (want !== got) problems.add(`sin combine(), la pregunta '${k}' tiene que ofrecer las mismas opciones que producción`);
        }
      }
    }
    const answers = Object.fromEntries(Object.entries(qs).map(([k, q]) => [k, fakeAnswer(q)]));
    let signals: Signals;
    try {
      signals = recipe.combine ? recipe.combine(answers, c) : point.prodSignals(answers, c);
    } catch (e) {
      problems.add(`combine() falla: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    for (const s of point.signals(c)) {
      const v = signals[s];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) problems.add(`la señal '${s}' falta o no está entre 0 y 1 (dio ${v})`);
    }
  }
  return [...problems];
}

// ───────────────────────── Carga ─────────────────────────

export const RECIPES_DIR = join(ROOT, "recipes");

/** Los nombres de las recetas de un punto: `prod` y los archivos de `recipes/<punto>/`. */
export function recipeNames(point: PointId): string[] {
  const dir = join(RECIPES_DIR, point);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.startsWith("_")) : [];
  return ["prod", ...files.map((f) => f.replace(/\.ts$/, ""))];
}

export async function loadRecipe(point: PointId, name: string): Promise<Recipe> {
  if (name === "prod") return prodRecipe(point);
  const file = join(RECIPES_DIR, point, `${name}.ts`);
  if (!existsSync(file)) throw new Error(`No existe la receta ${point}/${name} (${file}).`);
  const mod = (await import(pathToFileURL(file).href)) as { default?: Recipe };
  const recipe = mod.default;
  if (recipe === undefined) throw new Error(`${file} no exporta la receta por defecto.`);
  if (recipe.point !== point) throw new Error(`${file} es una receta de ${recipe.point}, no de ${point}.`);
  return { ...recipe, name };
}
