/**
 * Paquete independiente de memoria de hechos del usuario (`data/memory.json`).
 *
 * No depende de `src/core/` ni conoce `TaskContext`. Es dueño de su formato,
 * parsing, matching determinista y topes.
 *
 * Formato: `{ "facts": [{ "key", "value", "aliases"?, "origin"?, "createdAt"?, "lastUsedAt"? }] }` (también se lee una lista suelta, el formato viejo).
 * Un archivo ausente o inválido es una memoria vacía, nunca un error de la tarea.
 *
 * Escritura (doc de rediseño 06 §3): solo por `MemoryStore`, que usa la API de memoria después de que el usuario confirmó. Ninguna herramienta escribe este archivo
 * (Guard lo protege) y ningún modelo escribe memoria: a lo sumo propone un par que el usuario confirma.
 */

import fs from "node:fs";
import path from "node:path";

/** De dónde salió un hecho: lo pidió el usuario («acordate que…», a mano), respondió una pregunta de una tarea, o corrigió una tarea. */
export const FACT_ORIGINS = ["explicit", "answer", "correction", "manual"] as const;
export type FactOrigin = (typeof FACT_ORIGINS)[number];

/** Un hecho guardado por el usuario. */
export interface MemoryFact {
  readonly key: string;
  readonly value: string;
  readonly aliases?: readonly string[];
  readonly origin?: FactOrigin;
  /** Fechas en ms. */
  readonly createdAt?: number;
  readonly lastUsedAt?: number;
}

/** Aporte devuelto por `MemoryProvider.recall`. */
export interface Recalled {
  readonly key: string;
  readonly value: string;
}

/** Puerto mínimo v1 de memoria externa: solo lectura determinista. */
export interface MemoryProvider {
  recall(text: string, limit?: number): Promise<readonly Recalled[]>;
}

/** Tope de hechos que se pasan en una misma generación. */
export const MAX_FACTS_PER_PROMPT = 3;
/** Tope de entradas que se leen del archivo y de caracteres por clave y valor: la memoria no puede inflar el prompt. */
export const MAX_FACTS = 200;
export const MAX_KEY_CHARS = 80;
export const MAX_VALUE_CHARS = 300;

const STOP = new Set(
  "que cual cuales como donde cuando para por con una uno unos unas del los las sus sobre hay esta este ese esa son ser mis mio mia the and for with what which how are you was this that from my".split(
    " ",
  ),
);

/** Minúsculas y sin acentos. */
export const fold = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Recorte mínimo de plurales regulares (`-s`) sin tocar palabras de < 4 letras ni `-ss`/`-us`/`-is`. */
function normalizePlural(word: string): string {
  if (word.length >= 4 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) {
    return word.slice(0, -1);
  }
  return word;
}

/** Prefijos de 5 letras (o la palabra entera) de las palabras distintivas de `text`, sin las de `STOP`. */
export function stemsOf(text: string, stop: ReadonlySet<string> = STOP): Set<string> {
  const out = new Set<string>();
  for (const word of fold(text).split(/[^a-z0-9]+/)) {
    if (word.length < 3 || stop.has(word)) continue;
    const singular = normalizePlural(word);
    const stem = singular.slice(0, 5);
    if (!stop.has(singular) && !stop.has(stem)) out.add(stem);
  }
  return out;
}

/** Los hechos válidos de un JSON ya parseado; descarta lo que no tenga clave y valor de texto dentro de los topes. */
export function parseFacts(raw: unknown): MemoryFact[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "object" && raw !== null && Array.isArray((raw as { facts?: unknown }).facts)
      ? (raw as { facts: unknown[] }).facts
      : [];
  const out: MemoryFact[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const { key, value, aliases, origin, createdAt, lastUsedAt } = item as {
      key?: unknown;
      value?: unknown;
      aliases?: unknown;
      origin?: unknown;
      createdAt?: unknown;
      lastUsedAt?: unknown;
    };
    if (typeof key !== "string" || typeof value !== "string") continue;
    const k = key.trim();
    const v = value.trim();
    if (k === "" || v === "" || k.length > MAX_KEY_CHARS || v.length > MAX_VALUE_CHARS) continue;
    let validAliases: string[] | undefined;
    if (Array.isArray(aliases)) {
      const seen = new Set<string>([k]);
      const collected: string[] = [];
      for (const rawAlias of aliases) {
        if (typeof rawAlias !== "string") continue;
        const trimmed = rawAlias.trim();
        if (trimmed === "" || trimmed.length > MAX_KEY_CHARS || seen.has(trimmed)) continue;
        seen.add(trimmed);
        collected.push(trimmed);
      }
      if (collected.length > 0) validAliases = collected;
    }
    out.push({
      key: k,
      value: v,
      ...(validAliases === undefined ? {} : { aliases: validAliases }),
      ...(typeof origin === "string" && (FACT_ORIGINS as readonly string[]).includes(origin) ? { origin: origin as FactOrigin } : {}),
      ...(typeof createdAt === "number" ? { createdAt } : {}),
      ...(typeof lastUsedAt === "number" ? { lastUsedAt } : {}),
    });
    if (out.length >= MAX_FACTS) break;
  }
  return out;
}

/**
 * Los hechos cuya clave (o alguno de sus alias) aparece completa en `text` (todas sus palabras que distinguen, por prefijo).
 * Prioriza las coincidencias más específicas (mayor cantidad de stems), desempatando por orden del archivo, hasta `max`.
 */
export function selectFacts(text: string, facts: readonly MemoryFact[], max: number = MAX_FACTS_PER_PROMPT): MemoryFact[] {
  if (facts.length === 0 || text.trim() === "" || max <= 0) return [];
  const have = stemsOf(text);
  if (have.size === 0) return [];
  const matches: { readonly fact: MemoryFact; readonly score: number; readonly index: number }[] = [];
  for (let index = 0; index < facts.length; index++) {
    const fact = facts[index];
    let bestScore = 0;
    const candidates = fact.aliases ? [fact.key, ...fact.aliases] : [fact.key];
    for (const candidate of candidates) {
      const need = stemsOf(candidate);
      if (need.size === 0) continue;
      if ([...need].every((s) => have.has(s)) && need.size > bestScore) {
        bestScore = need.size;
      }
    }
    if (bestScore > 0) matches.push({ fact, score: bestScore, index });
  }
  matches.sort((a, b) => b.score - a.score || a.index - b.index);
  return matches.slice(0, max).map((m) => m.fact);
}


/**
 * Lector del archivo con caché por fecha de modificación: se edita a mano con Jarvis encendido y el cambio se ve en la tarea siguiente, sin releer el
 * disco en cada generación.
 */
export function createMemoryReader(file: string): () => readonly MemoryFact[] {
  let cached: { mtimeMs: number; facts: MemoryFact[] } | null = null;
  return () => {
    try {
      const { mtimeMs } = fs.statSync(file);
      if (cached !== null && cached.mtimeMs === mtimeMs) return cached.facts;
      const facts = parseFacts(JSON.parse(fs.readFileSync(file, "utf8")) as unknown);
      cached = { mtimeMs, facts };
      return facts;
    } catch {
      cached = null;
      return [];
    }
  };
}

const TOUCH_EVERY_MS = 60_000;

/** Misma clave, sin importar mayúsculas ni acentos. */
const sameKey = (a: string, b: string): boolean => fold(a.trim()) === fold(b.trim());

export type MemoryWriteResult = { readonly ok: true; readonly fact: MemoryFact; readonly replaced: boolean } | { readonly ok: false; readonly reason: string };

/**
 * Lectura y escritura del archivo de memoria. Escribe completo y atómico (temporal + rename). Validar que el valor no sea un secreto es de quien llama
 * (el núcleo tiene la detección): este paquete no depende de `src/core/`.
 */
export class MemoryStore {
  private readonly read: () => readonly MemoryFact[];

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.read = createMemoryReader(file);
  }

  list(): readonly MemoryFact[] {
    return this.read();
  }

  /** Agrega o reemplaza (misma clave) un hecho. */
  upsert(input: { readonly key: string; readonly value: string; readonly origin: FactOrigin; readonly aliases?: readonly string[] }): MemoryWriteResult {
    const key = input.key.trim().replace(/\s+/g, " ");
    const value = input.value.trim();
    if (key === "" || value === "") return { ok: false, reason: "La clave y el valor no pueden estar vacíos." };
    if (key.length > MAX_KEY_CHARS) return { ok: false, reason: `La clave supera ${MAX_KEY_CHARS} caracteres.` };
    if (value.length > MAX_VALUE_CHARS) return { ok: false, reason: `El valor supera ${MAX_VALUE_CHARS} caracteres.` };
    const facts = [...this.read()];
    const at = facts.findIndex((f) => sameKey(f.key, key));
    if (at === -1 && facts.length >= MAX_FACTS) return { ok: false, reason: `La memoria ya tiene ${MAX_FACTS} hechos: borrá alguno antes.` };
    const previous = at === -1 ? undefined : facts[at];
    const fact: MemoryFact = {
      key,
      value,
      origin: input.origin,
      createdAt: this.now(),
      ...(input.aliases !== undefined && input.aliases.length > 0 ? { aliases: input.aliases } : previous?.aliases !== undefined ? { aliases: previous.aliases } : {}),
    };
    if (at === -1) facts.push(fact);
    else facts[at] = fact;
    this.write(facts);
    return { ok: true, fact, replaced: at !== -1 };
  }

  /** Borra el hecho de esa clave; `false` si no existía. */
  remove(key: string): boolean {
    const facts = this.read();
    const kept = facts.filter((f) => !sameKey(f.key, key));
    if (kept.length === facts.length) return false;
    this.write(kept);
    return true;
  }

  /**
   * Marca el último uso de los hechos recuperados. Se recupera en cada preparación de llamada: un hecho usado hace menos de `TOUCH_EVERY_MS` no se reescribe.
   * Un fallo al escribir no afecta a la tarea.
   */
  touch(keys: readonly string[]): void {
    if (keys.length === 0) return;
    const at = this.now();
    let changed = false;
    const facts = this.read().map((f) => {
      if (!keys.some((k) => sameKey(k, f.key)) || (f.lastUsedAt !== undefined && at - f.lastUsedAt < TOUCH_EVERY_MS)) return f;
      changed = true;
      return { ...f, lastUsedAt: at };
    });
    if (!changed) return;
    try {
      this.write(facts);
    } catch {
      // el último uso es informativo
    }
  }

  private write(facts: readonly MemoryFact[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ facts }, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }
}

/** Proveedor de memoria respaldado por un archivo JSON (`data/memory.json`). Marca el último uso de lo que devuelve. */
export function createJsonMemoryProvider(file: string, store: MemoryStore = new MemoryStore(file)): MemoryProvider {
  return {
    async recall(text: string, limit: number = MAX_FACTS_PER_PROMPT): Promise<readonly Recalled[]> {
      const picked = selectFacts(text, store.list(), limit);
      store.touch(picked.map((f) => f.key));
      return picked.map((f) => ({ key: f.key, value: f.value }));
    },
  };
}
