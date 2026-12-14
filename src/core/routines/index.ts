/**
 * JARVIS Core — Rutinas explícitas del usuario (doc de rediseño 06 §4).
 *
 * Una rutina es una lista de ítems con nombre y frases de activación: «modo trabajo» → abrir VS Code en el proyecto, poner la playlist, silenciar notificaciones.
 * - **Activación por código:** el mensaje coincide con una frase (mismas palabras, sin acentos ni signos; se toleran hasta dos palabras de más, como «activá» o «poné»).
 *   Sin modelo: una rutina es lo más predecible del sistema.
 * - **Siembra el plan:** los ítems entran directo (`EngineDeps.seedItems`), sin D0 ni lista de pendientes. Cada ítem pasa por el pipeline completo (D1, Guard, niveles):
 *   una rutina no se saltea la seguridad.
 * - **Las crea el usuario:** a mano (API, `/rutina`) o aceptando la oferta al cerrar una tarea de varios ítems. Nunca se crean ni se activan solas.
 *
 * Formato de `data/routines.json`: `{ "routines": [{ "name", "triggers": [...], "items": [...], "createdAt" }] }`.
 */

import fs from "node:fs";
import path from "node:path";

export interface Routine {
  readonly name: string;
  readonly triggers: readonly string[];
  readonly items: readonly string[];
  readonly createdAt: number;
}

export const MAX_ROUTINES = 50;
export const MAX_ROUTINE_ITEMS = 12;
const MAX_TEXT = 200;
/** Palabras de más que se toleran alrededor de la frase («activá modo trabajo», «poné el modo trabajo»). */
const EXTRA_WORDS = 2;

const words = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "");

/** La rutina que activa `message`, o `null`. Gana la frase más larga. */
export function matchRoutine(routines: readonly Routine[], message: string): Routine | null {
  const said = words(message);
  if (said.length === 0) return null;
  let best: { routine: Routine; size: number } | null = null;
  for (const routine of routines) {
    for (const trigger of routine.triggers) {
      const need = words(trigger);
      if (need.length === 0 || said.length > need.length + EXTRA_WORDS) continue;
      // Las palabras de la frase, en orden y seguidas.
      const at = said.findIndex((_, i) => need.every((w, j) => said[i + j] === w));
      if (at === -1) continue;
      if (best === null || need.length > best.size) best = { routine, size: need.length };
    }
  }
  return best?.routine ?? null;
}

/** Los ítems válidos de una rutina (texto, sin vacíos ni repetidos, con topes). */
const cleanList = (list: unknown, max: number): string[] => {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const x of list) {
    if (typeof x !== "string") continue;
    const t = x.trim();
    if (t === "" || t.length > MAX_TEXT || out.includes(t)) continue;
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
};

export function parseRoutines(raw: unknown): Routine[] {
  const list = typeof raw === "object" && raw !== null && Array.isArray((raw as { routines?: unknown }).routines) ? (raw as { routines: unknown[] }).routines : [];
  const out: Routine[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    const triggers = cleanList(r.triggers, 5);
    const items = cleanList(r.items, MAX_ROUTINE_ITEMS);
    if (name === "" || triggers.length === 0 || items.length === 0) continue;
    out.push({ name, triggers, items, createdAt: typeof r.createdAt === "number" ? r.createdAt : 0 });
    if (out.length >= MAX_ROUTINES) break;
  }
  return out;
}

export type RoutineWriteResult = { readonly ok: true; readonly routine: Routine } | { readonly ok: false; readonly reason: string };

/** El archivo de rutinas. Escritura completa y atómica; un archivo ausente o roto es una lista vacía. */
export class RoutineStore {
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  list(): Routine[] {
    try {
      return parseRoutines(JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown);
    } catch {
      return [];
    }
  }

  match(message: string): Routine | null {
    return matchRoutine(this.list(), message);
  }

  /** Crea o reemplaza (mismo nombre) una rutina. */
  save(input: { readonly name: string; readonly triggers: readonly string[]; readonly items: readonly string[] }): RoutineWriteResult {
    const name = input.name.trim();
    const triggers = cleanList(input.triggers, 5);
    const items = cleanList(input.items, MAX_ROUTINE_ITEMS);
    if (name === "" || name.length > MAX_TEXT) return { ok: false, reason: "Falta el nombre de la rutina." };
    if (triggers.length === 0) return { ok: false, reason: "Falta la frase que la activa." };
    if (items.length === 0) return { ok: false, reason: "La rutina no tiene ítems." };
    const sameName = (r: Routine): boolean => words(r.name).join(" ") === words(name).join(" ");
    const others = this.list().filter((r) => !sameName(r));
    const clash = others.find((r) => r.triggers.some((t) => triggers.some((u) => words(t).join(" ") === words(u).join(" "))));
    if (clash !== undefined) return { ok: false, reason: `La frase ya activa la rutina «${clash.name}».` };
    if (others.length >= MAX_ROUTINES) return { ok: false, reason: `Ya hay ${MAX_ROUTINES} rutinas: borrá alguna antes.` };
    const routine: Routine = { name, triggers, items, createdAt: this.now() };
    this.write([...others, routine]);
    return { ok: true, routine };
  }

  remove(name: string): boolean {
    const all = this.list();
    const kept = all.filter((r) => words(r.name).join(" ") !== words(name).join(" "));
    if (kept.length === all.length) return false;
    this.write(kept);
    return true;
  }

  private write(routines: readonly Routine[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ routines }, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }
}
