/**
 * JARVIS Core — Memoria episódica (doc de rediseño 06 §5): qué se hizo, cuándo y con qué resultado.
 *
 * Un índice compacto que escribe el código al cerrarse cada tarea de la sesión: id, fecha, pedido, estado, el comienzo de la respuesta y las entidades (doc 05 §5).
 * Sale del contexto de la tarea, no de las trazas: el backend nunca lee las trazas. Dura más que los logs de tarea (`HISTORY_RETENTION_DAYS` contra `retentionDays`):
 * después de borrados los logs se pierde el detalle (pasos, llamadas), no el «qué y dónde».
 *
 * No se inyecta en los prompts: se consulta con la herramienta `recall_history` cuando D1 la elige. La búsqueda es por palabras (prefijos, como la memoria de
 * hechos), fecha y tipo de entidad. Determinista.
 */

import fs from "node:fs";
import path from "node:path";
import { stemsOf } from "../../memory/index.ts";
import type { EntityKind } from "../session/types.ts";

export interface HistoryEntry {
  readonly id: string;
  /** Cierre de la tarea, en ms. */
  readonly at: number;
  readonly request: string;
  readonly state: string;
  readonly answer: string;
  readonly entities: readonly { readonly kind: EntityKind; readonly value: string }[];
}

export interface HistoryQuery {
  readonly query?: string;
  /** Rango de fechas en ms (inclusive). */
  readonly from?: number;
  readonly to?: number;
  /** Solo tareas con una entidad de ese tipo. */
  readonly kind?: EntityKind;
  readonly limit?: number;
}

export const HISTORY_RETENTION_DAYS = 365;
const DAY_MS = 86_400_000;
export const HISTORY_ANSWER_CHARS = 500;
const MAX_ENTITIES = 12;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
/** Con más líneas vencidas que esto, se reescribe el archivo al cargar. */
const COMPACT_DROPPED = 50;

/** Tareas pasadas que coinciden con la consulta, las más relevantes primero (más palabras en común; a igualdad, la más reciente). */
export function searchHistory(entries: readonly HistoryEntry[], q: HistoryQuery): HistoryEntry[] {
  const limit = Math.min(Math.max(1, q.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const want = stemsOf(q.query ?? "");
  const scored: { entry: HistoryEntry; score: number }[] = [];
  for (const entry of entries) {
    if (q.from !== undefined && entry.at < q.from) continue;
    if (q.to !== undefined && entry.at > q.to) continue;
    if (q.kind !== undefined && !entry.entities.some((e) => e.kind === q.kind)) continue;
    let score = 0;
    if (want.size > 0) {
      const have = stemsOf([entry.request, entry.answer, ...entry.entities.map((e) => e.value)].join(" "));
      for (const s of want) if (have.has(s)) score++;
      if (score === 0) continue;
    }
    scored.push({ entry, score });
  }
  scored.sort((a, b) => b.score - a.score || b.entry.at - a.entry.at);
  return scored.slice(0, limit).map((s) => s.entry);
}

/** El texto que devuelve la herramienta: una línea de encabezado por tarea, su respuesta y sus entidades. */
/** Fecha y hora locales (`YYYY-MM-DD HH:MM`): el usuario pregunta por «ayer a la tarde», no en UTC. */
function localTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Sin el id de la tarea: no le sirve al usuario y el modelo lo copiaba en la respuesta. */
export function renderHistory(found: readonly HistoryEntry[]): string {
  if (found.length === 0) return "status: empty\nNo past task matches.";
  const blocks = found.map((e) => {
    const lines = [`- ${localTime(e.at)} · ${e.state}`, `  request: ${e.request}`];
    if (e.answer !== "") lines.push(`  answer: ${e.answer.replace(/\s+/g, " ")}`);
    for (const ent of e.entities) lines.push(`  ${ent.kind}: ${ent.value}`);
    return lines.join("\n");
  });
  return `status: found ${found.length}\n${blocks.join("\n")}`;
}

/** El índice en disco (`data/history.jsonl`): se agrega una línea por tarea; al cargar se descartan las vencidas. */
export class HistoryIndex {
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    private readonly retentionDays: number = HISTORY_RETENTION_DAYS,
  ) {}

  load(): HistoryEntry[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      return [];
    }
    const cutoff = this.now() - this.retentionDays * DAY_MS;
    const out: HistoryEntry[] = [];
    let dropped = 0;
    for (const line of raw.split("\n")) {
      if (line.trim() === "") continue;
      try {
        const e = JSON.parse(line) as HistoryEntry;
        if (typeof e.id !== "string" || typeof e.at !== "number" || typeof e.request !== "string") continue;
        if (e.at < cutoff) {
          dropped++;
          continue;
        }
        out.push({ ...e, answer: typeof e.answer === "string" ? e.answer : "", entities: Array.isArray(e.entities) ? e.entities : [] });
      } catch {
        // línea rota: se salta
      }
    }
    if (dropped > COMPACT_DROPPED) this.rewrite(out);
    return out;
  }

  append(entry: HistoryEntry): void {
    const clipped: HistoryEntry = {
      ...entry,
      answer: entry.answer.length > HISTORY_ANSWER_CHARS ? `${entry.answer.slice(0, HISTORY_ANSWER_CHARS - 1)}…` : entry.answer,
      entities: entry.entities.slice(0, MAX_ENTITIES),
    };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, `${JSON.stringify(clipped)}\n`);
    } catch (error) {
      console.error(`[History] no se pudo escribir el índice: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  search(q: HistoryQuery): HistoryEntry[] {
    return searchHistory(this.load(), q);
  }

  private rewrite(entries: readonly HistoryEntry[]): void {
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
      fs.renameSync(tmp, this.file);
    } catch {
      // se compacta la próxima vez
    }
  }
}
