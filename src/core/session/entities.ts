/**
 * JARVIS Core — Registro de entidades de la sesión (doc de rediseño 05 §5). Reemplaza los 500 caracteres del hilo.
 *
 * Al cerrarse una tarea, el código anota lo que produjo o tocó, sin modelo:
 * - `file` / `folder`: las rutas de las escrituras aprobadas y los archivos que cambió un agente (su diff);
 * - `url`: las direcciones de las lecturas aprobadas y de los hallazgos;
 * - `finding`: los hallazgos (`ítem => respuesta`);
 * - `process`: los procesos que dejó corriendo;
 * - `answer`: la respuesta final completa.
 *
 * Cómo entran a la tarea siguiente: si la continuación dice que el pedido sigue a la tarea anterior, todas las de esa tarea (`recalled`, fuente `session`); de tareas más viejas,
 * solo las que coinciden con palabras del pedido (`matchEntities`).
 */

import path from "node:path";

import { BUDGET } from "../budget.ts";
import type { ContextData, RecalledInput } from "../ctx/index.ts";
import { findingsOf } from "../ctx/index.ts";
import { urlsIn } from "../engine/call/precheck/sources.ts";
import { pathValuesOf } from "../policy/pathArgs.ts";
import type { Entity, EntityKind } from "./types.ts";

const MAX_PER_KIND = 12;
const MAX_MATCHED = 6;
const MIN_WORD = 4;
/** Palabras frecuentes que no identifican nada. */
const STOPWORDS = new Set(["para", "como", "este", "esta", "esto", "eso", "archivo", "carpeta", "hacer", "decime", "quiero", "sobre", "with", "from", "that", "this", "file", "folder", "the", "una", "unos", "unas", "todo", "todos", "antes", "despues", "después"]);

const looksLikeFile = (p: string): boolean => path.extname(p) !== "";

/** Las entidades de una tarea cerrada. */
export function entitiesOfTask(data: Pick<ContextData, "task" | "calls" | "facts" | "plan" | "result">, at: number): Entity[] {
  const taskId = data.task.id;
  const out = new Map<string, Entity>();
  const counts = new Map<EntityKind, number>();
  const add = (kind: EntityKind, value: string): void => {
    const v = value.trim();
    if (v === "") return;
    const key = `${kind}\u0000${v.toLowerCase()}`;
    if (out.has(key) || (counts.get(kind) ?? 0) >= MAX_PER_KIND) return;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    out.set(key, { taskId, kind, value: v, at });
  };

  for (const call of data.calls) {
    if (call.verdict !== "approved" || call.args === null) continue;
    if (call.kind === "write") for (const p of pathValuesOf(call.args)) add(looksLikeFile(p) ? "file" : "folder", p);
    if (call.kind === "read") for (const u of urlsIn(JSON.stringify(call.args))) add("url", u);
    // Un agente (`claude_code`) informa lo que cambió en su carpeta: `workdir: X` y líneas `+ a`, `~ b`, `- c`.
    const workdir = /\bworkdir:\s*([^·\n]+?)\s*(?:·|\n|$)/.exec(call.summary ?? "")?.[1];
    if (workdir !== undefined) {
      add("folder", workdir);
      for (const m of (call.summary ?? "").matchAll(/^[+~] (.+)$/gm)) add("file", path.join(workdir, m[1].trim()));
    }
  }
  for (const f of findingsOf(data)) {
    add("finding", `${f.goal} => ${f.finding}`);
    for (const u of urlsIn(f.finding)) add("url", u);
  }
  const processes = data.facts.process?.value;
  if (typeof processes === "string") for (const pid of processes.split(",")) add("process", pid.trim());
  if (data.result !== null && data.result.origin === "model") add("answer", data.result.text.slice(0, BUDGET.threadValueMax));
  return [...out.values()];
}

/**
 * Las entidades como `recalled` (`file_1`, `url_2`…; con `tag`, `file_m1`): la fuente `session` etiqueta el taint por el prefijo de la clave. `tag` separa las de la tarea anterior
 * de las encontradas por coincidencia, que entran a la misma tarea sin chocar de clave.
 */
export function recalledOfEntities(entities: readonly Entity[], tag = ""): RecalledInput[] {
  const n = new Map<EntityKind, number>();
  return entities.map((e) => {
    const i = (n.get(e.kind) ?? 0) + 1;
    n.set(e.kind, i);
    const max = e.kind === "answer" ? BUDGET.threadValueMax : BUDGET.recalledValueMax;
    return { stepId: null, source: "session", key: `${e.kind}_${tag}${i}`, value: e.value.length > max ? `${e.value.slice(0, max - 1)}…` : e.value, from: e.taskId };
  });
}

/** Minúsculas y sin acentos: «Mendoza» y «mendoza», «informe» e «infórme» se comparan igual. */
const fold = (text: string): string => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

const wordsOf = (text: string): string[] =>
  [...new Set(fold(text).split(/[^\p{L}\p{N}]+/u))].filter((w) => w.length >= MIN_WORD && !STOPWORDS.has(w));

/**
 * Entidades de tareas anteriores que el pedido nombra (`el informe de Mendoza`): una palabra del pedido que empieza una palabra de la entidad (para una ruta, de su nombre).
 * Sin las respuestas enteras (`answer`): entran solo con el hilo.
 */
export function matchEntities(entities: readonly Entity[], request: string, exclude: string | null): Entity[] {
  const words = wordsOf(request);
  if (words.length === 0) return [];
  const scored: { e: Entity; score: number }[] = [];
  for (const e of entities) {
    if (e.taskId === exclude || e.kind === "answer") continue;
    const target = e.kind === "file" || e.kind === "folder" ? path.basename(e.value) : e.value;
    const tw = wordsOf(target);
    const score = words.filter((w) => tw.some((t) => t.startsWith(w))).length;
    if (score > 0) scored.push({ e, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || b.e.at - a.e.at)
    .slice(0, MAX_MATCHED)
    .map((s) => s.e);
}
