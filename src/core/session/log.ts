/**
 * JARVIS Core — Persistencia de la sesión: un log JSONL de solo adición y un pliegue puro (el mismo patrón que el contexto de tarea).
 *
 * Cada cambio es una operación (`SessionOp`) que se agrega al archivo antes de aplicarse en memoria. Al cargar se pliegan todas; si el archivo creció mucho, se reescribe con
 * una sola foto (`snapshot`). Lo que se conserva tiene topes: los últimos `MAX_TURNS` turnos, las entidades de las últimas `MAX_ENTITY_TASKS` tareas.
 */

import fs from "node:fs";
import path from "node:path";

import { errorMessage, newId } from "../utils.ts";
import type { SessionData, SessionOp } from "./types.ts";

const MAX_TURNS = 400;
const MAX_ENTITY_TASKS = 30;
const MAX_TASKS = 500;
/** Líneas del log a partir de las cuales se compacta al cargar. */
const COMPACT_AT = 2_000;

export const emptySession = (id: string = newId("session")): SessionData => ({
  id,
  turns: [],
  tasks: [],
  active: null,
  queue: [],
  entities: [],
  clarify: null,
  offer: null,
  last: null,
  pending: [],
});

/** Ofertas de guardar que se conservan a la vez: la más vieja cae. */
const MAX_PENDING = 6;

/** Aplica una operación (puro). */
export function foldSession(data: SessionData, op: SessionOp): SessionData {
  switch (op.op) {
    case "snapshot":
      return { ...emptySession(op.data.id), ...op.data };
    case "turn":
      return { ...data, turns: [...data.turns, op.turn].slice(-MAX_TURNS) };
    case "task":
      return data.tasks.includes(op.taskId) ? data : { ...data, tasks: [...data.tasks, op.taskId].slice(-MAX_TASKS) };
    case "active":
      return { ...data, active: op.taskId };
    case "enqueue":
      return { ...data, queue: [...data.queue, op.request] };
    case "dequeue":
      return { ...data, queue: data.queue.filter((q) => q.id !== op.id) };
    case "entities": {
      const merged = [...data.entities, ...op.entities];
      const keep = new Set([...new Set(merged.map((e) => e.taskId))].slice(-MAX_ENTITY_TASKS));
      return { ...data, entities: merged.filter((e) => keep.has(e.taskId)) };
    }
    case "clarify":
      return { ...data, clarify: op.clarify };
    case "offer":
      return { ...data, offer: op.offer };
    case "last":
      return { ...data, last: op.last };
    case "pending":
      return { ...data, pending: [...data.pending.filter((o) => o.id !== op.offer.id), op.offer].slice(-MAX_PENDING) };
    case "pending_done":
      return { ...data, pending: data.pending.filter((o) => o.id !== op.id) };
  }
}

/** La sesión en disco: carga, agrega y compacta. Sin carpeta (`null`), vive solo en memoria (pruebas). */
export class SessionLog {
  private readonly file: string | null;

  constructor(dir: string | null) {
    this.file = dir === null ? null : path.join(dir, "session.jsonl");
  }

  load(): SessionData {
    if (this.file === null || !fs.existsSync(this.file)) return emptySession();
    let data = emptySession();
    let lines = 0;
    try {
      for (const line of fs.readFileSync(this.file, "utf8").split("\n")) {
        if (line.trim() === "") continue;
        lines++;
        try {
          data = foldSession(data, JSON.parse(line) as SessionOp);
        } catch {
          // una línea rota (corte al escribir): se salta
        }
      }
    } catch (error) {
      console.error(`[Session] no se pudo leer la sesión (${errorMessage(error)}); empieza una nueva.`);
      return emptySession();
    }
    if (lines > COMPACT_AT) this.rewrite(data);
    return data;
  }

  append(op: SessionOp): void {
    if (this.file === null) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, `${JSON.stringify(op)}\n`);
    } catch (error) {
      console.error(`[Session] no se pudo escribir la sesión: ${errorMessage(error)}`);
    }
  }

  private rewrite(data: SessionData): void {
    if (this.file === null) return;
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ op: "snapshot", data } satisfies SessionOp)}\n`);
      fs.renameSync(tmp, this.file);
    } catch (error) {
      console.error(`[Session] no se pudo compactar la sesión: ${errorMessage(error)}`);
    }
  }
}
