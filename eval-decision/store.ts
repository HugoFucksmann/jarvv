/**
 * eval-decision/store.ts — Dónde viven casos, etiquetas, caché y resultados.
 *
 * - `data/real/<dev|holdout>/<punto>.jsonl`: casos reales (consultas de ROOT). Solo se agregan; uno ya escrito no se reescribe (§3 del doc 10).
 *   `data/real/inputs/<punto>.jsonl`: consultas reales que no quedan en la traza (la sesión: `is_answer`), como entrada del constructor de ROOT.
 * - `data/synthetic/<dev|holdout>/<punto>.jsonl`: casos sintéticos, generados por `synth` desde `data/synthetic/inputs/<punto>.jsonl` (entrada + etiqueta).
 * - `data/<real|synthetic>/<carpeta>/`: una colección más (p. ej. `synthetic/GH`), con cualquier nombre que no sea dev, holdout ni inputs. Las entradas van arriba
 *   (`<carpeta>/<punto>.jsonl`, como en inputs/) y `synth` escribe los casos en `<carpeta>/dev/` y `<carpeta>/holdout/`. El reporte y `summary` la muestran aparte.
 * - `data/labels/<punto>.jsonl`: las etiquetas, una línea por cambio; rige la última de cada caso.
 * - `data/tiers/<punto>.jsonl`: conjunto de cada caso (regresión, difícil, falla), congelado (`tiers.ts`).
 * - `cache/<modelo>.jsonl`: respuestas del modelo por consulta (estado + preguntas), para no repetirlas.
 * - `results/`: reportes.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Case, Label, PointId, Source, Split } from "./types.ts";

export const ROOT = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = join(ROOT, "data");
export const LABELS_DIR = join(DATA_DIR, "labels");
export const CACHE_DIR = join(ROOT, "cache");
export const RESULTS_DIR = join(ROOT, "results");

export function readJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as T);
}

export function appendJsonl(file: string, rows: readonly unknown[]): void {
  if (rows.length === 0) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""), "utf8");
}

export function writeText(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

export const SOURCES: readonly Source[] = ["real", "synthetic"];
export const SPLITS: readonly Split[] = ["dev", "holdout"];

/** Las carpetas de `data/<source>/` que no son dev, holdout ni inputs: colecciones aparte, como `synthetic/GH`. */
export function extraFolders(source: Source, base = DATA_DIR): string[] {
  const dir = join(base, source);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => !["dev", "holdout", "inputs"].includes(d) && !d.startsWith("_") && !d.startsWith(".") && statSync(join(dir, d)).isDirectory())
    .sort();
}

/** Nombre de una colección: la fuente para las carpetas de siempre (`real`, `synthetic`), su nombre para una carpeta extra (`GH`). */
export const folderName = (source: Source, folder?: string): string => folder ?? source;

export const casesFile = (point: PointId, source: Source, split: Split, base = DATA_DIR, folder?: string): string =>
  folder === undefined ? join(base, source, split, `${point}.jsonl`) : join(base, source, folder, split, `${point}.jsonl`);
export const inputsFile = (point: PointId, source: Source, base = DATA_DIR, folder?: string): string =>
  folder === undefined ? join(base, source, "inputs", `${point}.jsonl`) : join(base, source, folder, `${point}.jsonl`);
export const labelsFile = (point: PointId, dir = LABELS_DIR): string => join(dir, `${point}.jsonl`);

/** Los casos de un punto, de todas las carpetas, con `source`, `split` y `folder` tomados de la carpeta. */
export function loadCases(point: PointId, base = DATA_DIR): Case[] {
  return SOURCES.flatMap((source) =>
    [undefined, ...extraFolders(source, base)].flatMap((folder) =>
      SPLITS.flatMap((split) => readJsonl<Case>(casesFile(point, source, split, base, folder)).map((c) => ({ ...c, source, split, folder: folderName(source, folder) }))),
    ),
  );
}

/** La etiqueta vigente de cada caso: la última línea de su id. */
export function loadLabels(point: PointId, dir = LABELS_DIR): Map<string, Label> {
  const out = new Map<string, Label>();
  for (const l of readJsonl<Label>(labelsFile(point, dir))) out.set(l.id, l);
  return out;
}

export function saveLabel(point: PointId, label: Label, dir = LABELS_DIR): void {
  appendJsonl(labelsFile(point, dir), [label]);
}
