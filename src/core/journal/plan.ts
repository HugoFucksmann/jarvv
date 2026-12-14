/**
 * JARVIS Core — Planear, capturar y sondear la inversa de una llamada (doc de rediseño 07 §4.1).
 *
 * El orden importa: medir antes, copiar después.
 * 1. **Planear** (`planUndo`, en la autorización, barato y sin copiar nada: el usuario todavía puede rechazar): con las rutas que la herramienta declara en `effects.undo`,
 *    mirar qué hay hoy en cada una y decidir la cobertura. Un archivo o una carpeta que supera el tope deja la cobertura en `manual`.
 * 2. **Capturar** (`captureUndo`, después de la confirmación y de D3, justo antes del despacho): copiar lo que se va a pisar o borrar y leer los valores (ajuste,
 *    portapapeles). Si falla, la llamada NO se ejecuta: nunca se ejecuta una escritura que se autorizó como reversible sin su copia.
 * 3. **Sondear** (`probePaths`, después de ejecutar): tamaño y hash de lo que quedó, para detectar conflictos al deshacer.
 */

import fs from "node:fs";
import path from "node:path";

import { effectsOf } from "../tools/manifest.ts";
import type { ProviderCallResult } from "../types/provider.ts";
import { JOURNAL_LIMITS, sha256, treeSize } from "./store.ts";
import type { JournalStore } from "./store.ts";
import type { CapturedUndo, Coverage, InverseOp, PathProbe, UndoPlan, UndoTarget } from "./types.ts";

const ORDER: Readonly<Record<Coverage, number>> = { full: 0, partial: 1, manual: 2 };
const worst = (a: Coverage, b: Coverage): Coverage => (ORDER[a] >= ORDER[b] ? a : b);

const isAbsolute = (p: string): boolean => path.win32.isAbsolute(p) || path.posix.isAbsolute(p);

/** ¿La ruta cabe en una copia? `null` si no existe. */
function fits(p: string): boolean | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(p);
  } catch {
    return null;
  }
  if (stat.isFile()) return stat.size <= JOURNAL_LIMITS.maxCopyBytes;
  return treeSize(p, JOURNAL_LIMITS.maxCopyBytes, JOURNAL_LIMITS.maxFilesPerCall) !== null;
}

/**
 * La inversa planeada de una llamada con sus argumentos ya resueltos, o `null` si la herramienta no modifica nada que se deshaga (`"none"`, `"ephemeral"`, una lectura o una
 * regla que no tiene rutas que mirar). No copia nada.
 */
export function planUndo(tool: string, args: Readonly<Record<string, unknown>>): UndoPlan | null {
  const rule = effectsOf(tool)?.undo;
  if (rule === undefined || rule === "none" || rule === "ephemeral") return null;
  const declared = rule(args);
  if (declared === null) return null;
  let coverage: Coverage = declared.coverage ?? "full";
  let note = declared.note;
  const targets: UndoTarget[] = [];
  for (const target of declared.targets) {
    const paths = target.kind === "path" ? [target.path] : target.kind === "move" ? [target.from, target.to] : [];
    if (paths.some((p) => !isAbsolute(p))) {
      coverage = worst(coverage, "partial");
      note ??= "una ruta no es absoluta";
      continue;
    }
    // Lo que se va a pisar o borrar tiene que caber en una copia.
    const overwritten = target.kind === "path" && target.role === "replace" ? target.path : target.kind === "move" ? target.to : null;
    if (overwritten !== null && fits(overwritten) === false) {
      coverage = worst(coverage, "manual");
      note = `«${overwritten}» supera el tope de copia`;
      continue;
    }
    if (target.kind === "path" && target.role === "into" && fs.existsSync(target.path)) {
      coverage = worst(coverage, "partial");
      note ??= "se escribe dentro de una carpeta que ya existía";
    }
    targets.push(target);
  }
  return note === undefined ? { coverage, targets } : { coverage, targets, note };
}

/** Lo que necesita la captura además del disco: leer un ajuste o el portapapeles con su herramienta, y las rutas de un comando. */
export interface CaptureIO {
  readonly callTool: (tool: string, args: Readonly<Record<string, unknown>>) => Promise<ProviderCallResult>;
  readonly commandPaths?: (command: string) => Promise<readonly string[] | null>;
}

/** Un valor del resultado estructurado de una herramienta nativa (`structuredContent.data`). */
function dataOf(result: ProviderCallResult): Record<string, unknown> {
  const structured = result.structuredContent as { data?: Record<string, unknown> } | undefined;
  return structured?.data ?? {};
}

/** Copia lo que hay en `p` (archivo o carpeta) y devuelve la operación que lo restaura, o `null` si no existe. */
function snapshot(store: JournalStore, p: string, treeId: string): InverseOp | null {
  const stat = fs.statSync(p, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  return stat.isFile() ? { op: "restore", path: p, blob: store.putFile(p) } : { op: "restore_tree", path: p, tree: store.putTree(p, treeId) };
}

/**
 * Captura la inversa justo antes del despacho. Lanza si no puede copiar (archivo bloqueado, disco lleno): quien llama NO ejecuta la llamada.
 * El orden de `inverse` es el de deshacer.
 */
export async function captureUndo(store: JournalStore, plan: UndoPlan, io: CaptureIO, id = store.nextId()): Promise<CapturedUndo> {
  const inverse: InverseOp[] = [];
  const watch: string[] = [];
  const said: string[] = [];
  let coverage = plan.coverage;
  let n = 0;
  for (const target of plan.targets) {
    switch (target.kind) {
      case "path": {
        watch.push(target.path);
        const exists = fs.existsSync(target.path);
        if (target.role === "folder") {
          if (!exists) {
            inverse.push({ op: "delete", path: target.path, ifEmpty: true });
            said.push(`borrar la carpeta ${target.path} si sigue vacía`);
          }
        } else if (target.role === "into") {
          if (!exists) {
            inverse.push({ op: "delete", path: target.path });
            said.push(`borrar ${target.path}`);
          }
        } else {
          const restore = snapshot(store, target.path, `${id}-${n++}`);
          // Lo que no existía se borra; lo que existía se restaura (un borrado: se vuelve a crear desde la copia).
          inverse.push(restore ?? { op: "delete", path: target.path });
          said.push(restore === null ? `borrar ${target.path}` : `restaurar ${target.path}`);
        }
        break;
      }
      case "move": {
        watch.push(target.from, target.to);
        const pisado = snapshot(store, target.to, `${id}-${n++}`);
        inverse.push({ op: "move", from: target.to, to: target.from });
        if (pisado !== null) inverse.push(pisado);
        said.push(`devolver ${target.to} a ${target.from}`);
        break;
      }
      case "setting": {
        const value = dataOf(await io.callTool("pc_settings", { setting: target.name, action: "get" })).value;
        if (typeof value !== "string" && typeof value !== "number") throw new Error(`no se pudo leer el valor actual de '${target.name}'`);
        if (value === "unknown") throw new Error(`no se pudo leer el valor actual de '${target.name}'`);
        inverse.push({ op: "setting", name: target.name, value });
        said.push(`volver ${target.name} a ${value}`);
        break;
      }
      case "clipboard": {
        // El texto completo viaja en `structuredContent.raw` (el `text` del resultado va recortado).
        const result = await io.callTool("clipboard", { action: "read" });
        const raw = (result.structuredContent as { raw?: unknown } | undefined)?.raw;
        if (result.isError === true || typeof raw !== "string") throw new Error("no se pudo leer el portapapeles");
        const text = raw;
        inverse.push({ op: "clipboard", blob: store.putBlob(text) });
        said.push("restaurar el portapapeles");
        break;
      }
      case "command": {
        // Parcial a propósito (doc 07 §4.4): se copian los archivos que el análisis resuelve y existen; lo que no ve, no se promete.
        coverage = worst(coverage, "partial");
        const paths = (await io.commandPaths?.(target.command)) ?? [];
        for (const p of paths) {
          if (!isAbsolute(p)) continue;
          const stat = fs.statSync(p, { throwIfNoEntry: false });
          if (stat?.isFile() !== true || stat.size > JOURNAL_LIMITS.maxCopyBytes) continue;
          watch.push(p);
          inverse.push({ op: "restore", path: p, blob: store.putFile(p) });
          said.push(`restaurar ${p}`);
        }
        break;
      }
    }
  }
  const summary = said.length === 0 ? "nada que revertir" : said.join("; ");
  const watched = [...new Set(watch)];
  return { id, coverage, inverse, watch: watched, pre: probePaths(watched), summary };
}

/** Cómo quedaron las rutas después de ejecutar. Una carpeta no lleva hash. */
export function probePaths(paths: readonly string[]): PathProbe[] {
  return paths.map((p) => {
    const stat = fs.statSync(p, { throwIfNoEntry: false });
    if (stat === undefined) return { path: p, exists: false };
    if (!stat.isFile()) return { path: p, exists: true };
    return stat.size <= JOURNAL_LIMITS.maxCopyBytes ? { path: p, exists: true, size: stat.size, hash: sha256(fs.readFileSync(p)) } : { path: p, exists: true, size: stat.size };
  });
}
