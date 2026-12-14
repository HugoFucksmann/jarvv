/**
 * eval-decision/store.ts — Dónde viven casos, etiquetas, caché y resultados.
 *
 * - `data/cases/<punto>.jsonl`: los casos. Solo se agregan; uno ya escrito no se reescribe (§3 del doc 10).
 * - `data/labels/<punto>.jsonl`: las etiquetas, una línea por cambio; rige la última de cada caso.
 * - `data/tiers/<punto>.jsonl`: conjunto de cada caso (regresión, difícil, falla), congelado (`tiers.ts`).
 * - `cache/<modelo>.jsonl`: respuestas del modelo por consulta (estado + preguntas), para no repetirlas.
 * - `results/`: reportes.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Case, Label, PointId } from "./types.ts";

export const ROOT = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = join(ROOT, "data");
export const CASES_DIR = join(DATA_DIR, "cases");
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

export const casesFile = (point: PointId, dir = CASES_DIR): string => join(dir, `${point}.jsonl`);
export const labelsFile = (point: PointId, dir = LABELS_DIR): string => join(dir, `${point}.jsonl`);

export function loadCases(point: PointId, dir = CASES_DIR): Case[] {
  return readJsonl<Case>(casesFile(point, dir));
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
