/**
 * JARVIS Core — Almacén del diario de deshacer (doc de rediseño 07 §3 y §5).
 *
 * `data/journal/`:
 * - `journal.jsonl`: log de solo adición (`{ t: "entry", entry }` al registrar una llamada, `{ t: "state", id, state, at }` al deshacerla o vencerla). El estado se
 *   obtiene plegando el log, como los logs de tarea.
 * - `blobs/<sha256>`: copias de archivos por contenido, deduplicadas (diez ediciones del mismo archivo chico no ocupan diez veces).
 * - `trees/<id>/`: copias de carpetas (lo que se borra entero).
 *
 * Lo protege Guard como `data/tasks/` (ninguna herramienta lo lee ni lo escribe) y nunca sale a un sub agente ni a la web: guarda copias de archivos del usuario.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { EntryState, JournalEntry } from "./types.ts";

/** Topes del diario (doc 07 §5). */
export const JOURNAL_LIMITS = {
  /** Tamaño de una copia (un archivo o una carpeta entera). */
  maxCopyBytes: 50 * 1024 * 1024,
  /** Tamaño total del almacén: por encima se vencen las entradas más viejas. */
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  /** Antigüedad de una entrada. */
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  /** Archivos por llamada (una carpeta con más no se copia). */
  maxFilesPerCall: 500,
} as const;

type LogLine = { readonly t: "entry"; readonly entry: JournalEntry } | { readonly t: "state"; readonly id: string; readonly state: EntryState; readonly at: number };

export const sha256 = (data: Buffer | string): string => crypto.createHash("sha256").update(data).digest("hex");

/** Bytes y archivos de una carpeta, cortando al pasar los topes (`null` = la supera). */
export function treeSize(dir: string, maxBytes: number, maxFiles: number): { bytes: number; files: number } | null {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else {
        files++;
        bytes += fs.statSync(full).size;
        if (bytes > maxBytes || files > maxFiles) return null;
      }
    }
  }
  return { bytes, files };
}

export class JournalStore {
  private readonly logFile: string;
  private readonly blobsDir: string;
  private readonly treesDir: string;
  private counter = 0;

  constructor(readonly dir: string) {
    this.logFile = path.join(dir, "journal.jsonl");
    this.blobsDir = path.join(dir, "blobs");
    this.treesDir = path.join(dir, "trees");
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.blobsDir, { recursive: true });
    fs.mkdirSync(this.treesDir, { recursive: true });
  }

  /** Id nuevo de entrada (`j…`), único en el proceso y ordenable por tiempo. */
  nextId(now = Date.now()): string {
    this.counter = (this.counter + 1) % 1_000_000;
    return `j${now.toString(36)}${this.counter.toString(36).padStart(4, "0")}${crypto.randomBytes(2).toString("hex")}`;
  }

  /** Copia un contenido por su hash (si ya está, no lo vuelve a escribir). Devuelve el hash. */
  putBlob(data: Buffer | string): string {
    this.ensureDirs();
    const hash = sha256(data);
    const file = path.join(this.blobsDir, hash);
    if (!fs.existsSync(file)) fs.writeFileSync(file, data);
    return hash;
  }

  /** Copia un archivo del usuario. */
  putFile(file: string): string {
    return this.putBlob(fs.readFileSync(file));
  }

  readBlob(hash: string): Buffer {
    return fs.readFileSync(path.join(this.blobsDir, hash));
  }

  /** Copia una carpeta entera; devuelve el id de la copia. */
  putTree(dir: string, id: string): string {
    this.ensureDirs();
    fs.cpSync(dir, path.join(this.treesDir, id), { recursive: true, errorOnExist: false, force: true });
    return id;
  }

  treePath(id: string): string {
    return path.join(this.treesDir, id);
  }

  private appendLine(line: LogLine): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.appendFileSync(this.logFile, `${JSON.stringify(line)}\n`);
  }

  append(entry: JournalEntry): void {
    this.appendLine({ t: "entry", entry });
  }

  setState(id: string, state: EntryState, at = Date.now()): void {
    this.appendLine({ t: "state", id, state, at });
  }

  /** Todas las entradas con su estado actual, en orden de registro. Una línea rota (escritura cortada) se ignora. */
  entries(): JournalEntry[] {
    if (!fs.existsSync(this.logFile)) return [];
    const byId = new Map<string, JournalEntry>();
    for (const raw of fs.readFileSync(this.logFile, "utf8").split("\n")) {
      if (raw.trim() === "") continue;
      let line: LogLine;
      try {
        line = JSON.parse(raw) as LogLine;
      } catch {
        continue;
      }
      if (line.t === "entry") byId.set(line.entry.id, line.entry);
      else {
        const current = byId.get(line.id);
        if (current !== undefined) byId.set(line.id, { ...current, state: line.state });
      }
    }
    return [...byId.values()];
  }

  get(id: string): JournalEntry | undefined {
    return this.entries().find((e) => e.id === id);
  }

  /** Bytes que ocupan las copias. */
  usage(): number {
    let total = 0;
    for (const dir of [this.blobsDir, this.treesDir]) {
      if (!fs.existsSync(dir)) continue;
      const size = treeSize(dir, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      total += size?.bytes ?? 0;
    }
    return total;
  }

  /**
   * Retención (doc 07 §5): vencen las entradas activas más viejas que `maxAgeMs` y, si el almacén pasa `maxTotalBytes`, las más viejas primero. Después se borran
   * las copias que ninguna entrada activa usa. Devuelve cuántas entradas vencieron.
   */
  prune(now = Date.now(), limits: { maxAgeMs: number; maxTotalBytes: number } = JOURNAL_LIMITS): number {
    let expired = 0;
    const active = this.entries().filter((e) => e.state === "active" || e.state === "conflict");
    for (const entry of active) {
      if (now - entry.at > limits.maxAgeMs) {
        this.setState(entry.id, "expired", now);
        expired++;
      }
    }
    this.sweep();
    let usage = this.usage();
    for (const entry of this.entries().filter((e) => e.state === "active" || e.state === "conflict")) {
      if (usage <= limits.maxTotalBytes) break;
      this.setState(entry.id, "expired", now);
      expired++;
      this.sweep();
      usage = this.usage();
    }
    return expired;
  }

  /** Borra las copias que ya no usa ninguna entrada activa o en conflicto. */
  private sweep(): void {
    const live = this.entries().filter((e) => e.state === "active" || e.state === "conflict");
    const blobs = new Set<string>();
    const trees = new Set<string>();
    for (const entry of live) {
      for (const op of entry.inverse) {
        if (op.op === "restore" || op.op === "clipboard") blobs.add(op.blob);
        if (op.op === "restore_tree") trees.add(op.tree);
      }
    }
    if (fs.existsSync(this.blobsDir)) for (const name of fs.readdirSync(this.blobsDir)) if (!blobs.has(name)) fs.rmSync(path.join(this.blobsDir, name), { force: true });
    if (fs.existsSync(this.treesDir)) for (const name of fs.readdirSync(this.treesDir)) if (!trees.has(name)) fs.rmSync(path.join(this.treesDir, name), { recursive: true, force: true });
  }
}

/** La carpeta del diario (`data/journal`), junto a `refsDir` como `data/tasks`. */
export function journalDirFromRefs(refsDir: string): string {
  return path.join(path.dirname(path.resolve(refsDir)), "journal");
}
