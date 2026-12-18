/**
 * JARVIS Core — Deshacer (doc de rediseño 07 §7.2).
 *
 * Determinista y sin modelo: se juntan las entradas (una llamada o una tarea, de la más nueva a la más vieja), se compara el estado actual con `post` y se ejecutan
 * las inversas. Una entrada cuyo archivo cambió después (lo editó el usuario u otra tarea) queda en `conflict`: no se pisa a ciegas, se muestra y el usuario decide
 * (`force` restaura igual). Cada entrada deshecha queda `undone` en el log del diario (auditoría). Nunca se revierte nada automáticamente: siempre lo pide el usuario.
 */

import fs from "node:fs";
import path from "node:path";

import type { ProviderCallResult } from "../types/provider.ts";
import { probePaths } from "./plan.ts";
import type { JournalStore } from "./store.ts";
import type { InverseOp, JournalEntry } from "./types.ts";
import { errorMessage } from "../utils.ts";

/** Lo que el deshacer necesita además del disco: aplicar un ajuste o el portapapeles con su herramienta. */
export interface UndoIO {
  readonly callTool: (tool: string, args: Readonly<Record<string, unknown>>) => Promise<ProviderCallResult>;
}

/** Por qué una entrada no se puede deshacer sin pisar algo, o `null` si el estado actual es el que dejó la llamada. */
export function conflictOf(entry: JournalEntry): string | null {
  if (entry.post.length === 0) return null;
  const now = probePaths(entry.post.map((p) => p.path));
  for (let i = 0; i < entry.post.length; i++) {
    const before = entry.post[i];
    const current = now[i];
    if (before.exists !== current.exists) return `${before.path} ${current.exists ? "apareció" : "ya no está"} después de la tarea`;
    if (before.hash !== undefined && before.hash !== current.hash) return `${before.path} cambió después de la tarea`;
  }
  return null;
}

/** Las entradas que se pueden deshacer: activas o en conflicto, de la más nueva a la más vieja. */
export function undoable(store: JournalStore, filter: { readonly taskId?: string; readonly ids?: readonly string[] }): JournalEntry[] {
  return store
    .entries()
    .filter((e) => (e.state === "active" || e.state === "conflict") && (filter.taskId === undefined || e.taskId === filter.taskId) && (filter.ids === undefined || filter.ids.includes(e.id)))
    .sort((a, b) => b.at - a.at);
}

export interface UndoPreviewItem {
  readonly id: string;
  readonly taskId: string;
  readonly callId: string;
  readonly tool: string;
  readonly coverage: JournalEntry["coverage"];
  readonly summary: string;
  readonly conflict: string | null;
}

/** Lo que se va a revertir, para la única confirmación del lote (doc 07 §7.2.3). */
export function previewUndo(store: JournalStore, filter: { readonly taskId?: string; readonly ids?: readonly string[] }): UndoPreviewItem[] {
  return undoable(store, filter).map((e) => ({ id: e.id, taskId: e.taskId, callId: e.callId, tool: e.tool, coverage: e.coverage, summary: e.summary, conflict: conflictOf(e) }));
}

function moveBack(from: string, to: string): void {
  if (!fs.existsSync(from)) throw new Error(`${from} ya no está`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch {
    // Otra unidad: copiar y borrar.
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

async function apply(store: JournalStore, op: InverseOp, io: UndoIO): Promise<void> {
  switch (op.op) {
    case "delete": {
      const stat = fs.statSync(op.path, { throwIfNoEntry: false });
      if (stat === undefined) return;
      if (op.ifEmpty) {
        if (stat.isDirectory() && fs.readdirSync(op.path).length === 0) fs.rmdirSync(op.path);
        return;
      }
      fs.rmSync(op.path, { recursive: true, force: true });
      return;
    }
    case "restore":
      fs.mkdirSync(path.dirname(op.path), { recursive: true });
      fs.rmSync(op.path, { recursive: true, force: true });
      fs.writeFileSync(op.path, store.readBlob(op.blob));
      return;
    case "restore_tree":
      fs.rmSync(op.path, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(op.path), { recursive: true });
      fs.cpSync(store.treePath(op.tree), op.path, { recursive: true });
      return;
    case "move":
      moveBack(op.from, op.to);
      return;
    case "setting": {
      const result = await io.callTool("pc_settings", { setting: op.name, action: "set", value: op.value });
      if (result.isError === true) throw new Error(`no se pudo volver ${op.name} a ${op.value}`);
      return;
    }
    case "clipboard": {
      const result = await io.callTool("clipboard", { action: "write", text: store.readBlob(op.blob).toString("utf8") });
      if (result.isError === true) throw new Error("no se pudo restaurar el portapapeles");
      return;
    }
  }
}

export interface UndoResult {
  readonly id: string;
  readonly outcome: "undone" | "conflict" | "failed";
  readonly detail: string;
}

/**
 * Deshace las entradas elegidas, de la más nueva a la más vieja. Sin `force`, una entrada en conflicto no se toca (queda `conflict`). Un error a mitad de una entrada
 * la deja `active` con el motivo: lo ya revertido de esa entrada no se rehace.
 */
export async function undoEntries(store: JournalStore, filter: { readonly taskId?: string; readonly ids?: readonly string[] }, io: UndoIO, options: { readonly force?: boolean } = {}): Promise<UndoResult[]> {
  const results: UndoResult[] = [];
  for (const entry of undoable(store, filter)) {
    const conflict = conflictOf(entry);
    if (conflict !== null && options.force !== true) {
      if (entry.state !== "conflict") store.setState(entry.id, "conflict");
      results.push({ id: entry.id, outcome: "conflict", detail: conflict });
      continue;
    }
    try {
      for (const op of entry.inverse) await apply(store, op, io);
      store.setState(entry.id, "undone");
      results.push({ id: entry.id, outcome: "undone", detail: entry.summary });
    } catch (error) {
      results.push({ id: entry.id, outcome: "failed", detail: errorMessage(error) });
    }
  }
  return results;
}
