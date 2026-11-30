/**
 * JARVIS Core — Almacén de tareas: las que viven en RAM (con tope), el resumen de todas las conocidas y su recuperación desde el log en disco.
 *
 * - Caché en RAM: como máximo `MAX_RETAINED_TASKS`; las anteriores se reconstruyen desde su log bajo demanda.
 * - Al arrancar, las más recientes se reproducen completas y toda tarea que no esté cerrada con respuesta se cierra con `restart`; el resto se lista
 *   leyendo solo cabecera y los dos últimos registros (reproducir todos los logs demoraría el arranque).
 * - Retención: se expulsan las terminales más antiguas y, si aun así se excede, se cancela la tarea en espera más antigua (abandonada).
 */

import fs from "node:fs";
import type { TaskContext } from "../ctx/index.ts";
import { TaskRuntime } from "../engine/shared/runtime.ts";
import { listTaskLogFiles, readTaskLog, summarizeClosedTaskLog, taskLogPath } from "../taskLog.ts";
import { MAX_RETAINED_TASKS } from "../types/limits.ts";
import { closeOnRestart } from "./closing.ts";
import { summaryOf } from "./project.ts";
import type { TaskEntry, TaskSummary } from "./types.ts";

export class TaskStore {
  /** Caché en RAM (máximo `MAX_RETAINED_TASKS`). */
  private readonly entries = new Map<string, TaskEntry>();
  /** Resumen en memoria de todas las tareas válidas conocidas (en caché o en disco), para `list()`. */
  private readonly summaries = new Map<string, TaskSummary>();
  /** Tareas cuyo log resultó ilegible al arrancar o consultar (no se cargan a medias; el archivo se conserva en disco). */
  private readonly unreadable = new Map<string, string>();
  /** Tareas que estaban abiertas al arrancar y se cerraron con `restart`. */
  private readonly restartedOnStartup: TaskSummary[] = [];

  constructor(
    private readonly tasksDir: string,
    private readonly onListenerError: (error: unknown) => void,
  ) {
    this.restoreFromDisk();
  }

  entry(taskId: string): TaskEntry | undefined {
    return this.entries.get(taskId);
  }

  values(): IterableIterator<TaskEntry> {
    return this.entries.values();
  }

  /** Ids de las tareas retenidas en memoria (la retención en disco no borra sus refs ni su log). */
  ids(): string[] {
    return [...this.entries.keys()];
  }

  /** Tareas sin cerrar (en curso o esperando al usuario). */
  activeCount(): number {
    let active = 0;
    for (const { ctx } of this.entries.values()) if (!ctx.isClosed()) active++;
    return active;
  }

  /** Registra una tarea nueva y aplica el tope de retención. */
  add(entry: TaskEntry, summary: TaskSummary): void {
    this.entries.set(entry.ctx.task.id, entry);
    this.summaries.set(entry.ctx.task.id, summary);
    this.prune();
  }

  setSummary(taskId: string, summary: TaskSummary): void {
    this.summaries.set(taskId, summary);
  }

  /** Tareas que estaban no terminales al arrancar el servidor y se cerraron con motivo `restart`. */
  interruptedOnStartup(): readonly TaskSummary[] {
    return [...this.restartedOnStartup];
  }

  list(): TaskSummary[] {
    const out: TaskSummary[] = [];
    for (const [id, summary] of this.summaries) {
      if (!this.entries.has(id) && !fs.existsSync(taskLogPath(this.tasksDir, id))) {
        this.summaries.delete(id);
        continue;
      }
      out.push(summary);
    }
    return out;
  }

  /** El contexto de una tarea: el de RAM si está, o el reconstruido desde su log. */
  contextOf(taskId: string): TaskContext | null {
    return this.entries.get(taskId)?.ctx ?? this.loadFromDisk(taskId);
  }

  /** Reconstruye una tarea desde su log (solo lectura). `null` si no existe o el log es ilegible. */
  loadFromDisk(taskId: string): TaskContext | null {
    if (this.unreadable.has(taskId)) return null;
    const filePath = taskLogPath(this.tasksDir, taskId);
    if (!fs.existsSync(filePath)) return null;
    const result = readTaskLog(filePath, { onListenerError: this.onListenerError });
    if (!result.ok) {
      this.markUnreadable(taskId, filePath, result.reason);
      return null;
    }
    return result.ctx;
  }

  private markUnreadable(taskId: string, filePath: string, reason: string): void {
    this.unreadable.set(taskId, reason);
    console.warn(`[Tasks] log ilegible '${taskId}' (${filePath}): ${reason}`);
  }

  /**
   * Al arrancar: las `MAX_RETAINED_TASKS` tareas más recientes se reproducen completas (quedan en la caché de RAM) y cualquier tarea que no esté cerrada y con respuesta se
   * cierra con `restart`. El resto, ya cerradas, se listan leyendo solo cabecera y los dos últimos registros (`summarizeClosedTaskLog`): reproducir todos los logs
   * (hasta `retentionDays` y `retentionMaxMb`) demoraría el arranque. Un log viejo que ese resumen no entiende sí se reproduce completo.
   */
  private restoreFromDisk(): void {
    const files = listTaskLogFiles(this.tasksDir);
    const firstRecent = Math.max(0, files.length - MAX_RETAINED_TASKS);

    files.forEach(({ taskId, filePath }, index) => {
      const recent = index >= firstRecent;
      if (!recent) {
        const closed = summarizeClosedTaskLog(filePath);
        if (closed !== null) {
          this.summaries.set(taskId, {
            id: closed.id,
            mode: closed.mode,
            request: closed.request,
            state: closed.state,
            stopReason: closed.stopReason,
            startedAt: closed.startedAt,
            n: closed.n,
            waiting: null,
          });
          return;
        }
      }
      const result = readTaskLog(filePath, { onListenerError: this.onListenerError, attachLiveWriter: true });
      if (!result.ok) {
        this.markUnreadable(result.id, filePath, result.reason);
        return;
      }
      const { ctx } = result;
      if (!ctx.isClosed() || ctx.result === null) {
        closeOnRestart(ctx);
        this.restartedOnStartup.push(summaryOf(ctx, null));
      }
      this.summaries.set(taskId, summaryOf(ctx, null));
      if (recent) this.entries.set(taskId, { ctx, runtime: new TaskRuntime({ onChange: () => undefined }) });
    });
  }

  /** Tope de tareas retenidas: expulsa las terminales con respuesta y, si aun así se excede, cancela las esperas más antiguas hasta cubrir el excedente. */
  private prune(): void {
    this.evictFinished();
    const excess = this.entries.size - MAX_RETAINED_TASKS;
    if (excess <= 0) return;
    const abandoned = [...this.entries.values()].filter((e) => e.runtime.waiting !== null).slice(0, excess);
    for (const entry of abandoned) {
      console.warn(`[Tasks] Tope de ${MAX_RETAINED_TASKS} tareas: se cancela la tarea en espera más antigua '${entry.ctx.task.id}'.`);
      entry.runtime.cancel(); // cierra de forma asíncrona: se expulsa en la próxima tarea
    }
  }

  private evictFinished(): void {
    for (const [id, entry] of this.entries) {
      if (this.entries.size <= MAX_RETAINED_TASKS) return;
      if (entry.ctx.isClosed() && entry.ctx.result !== null) this.entries.delete(id);
    }
  }
}
