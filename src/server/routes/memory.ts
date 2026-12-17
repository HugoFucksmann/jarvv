/** Memoria y rutinas del usuario. */

import type express from "express";
import type { MemoryStore } from "../../memory/index.ts";
import type { RoutineStore } from "../../core/routines/index.ts";
import { secretFinding } from "../../core/policy/egress.ts";
import { text } from "./shared.ts";

export interface MemoryStores {
  readonly memory: MemoryStore;
  readonly routines: RoutineStore;
}

// ───────────────────────── Lecturas para la interfaz ─────────────────────────

/** Hechos y rutinas: listar, guardar a mano y borrar. La memoria nunca la escribe una herramienta: solo esta API, por pedido del usuario. */
export function registerMemory(router: express.Router, stores: MemoryStores): void {
  const { memory, routines } = stores;
  router.get('/memory', (_req, res) => {
    res.json({ facts: memory.list() });
  });
  router.post('/memory', (req, res) => {
    const key = text(req.body?.key);
    const value = text(req.body?.value);
    if (!key || !value) return void res.status(400).json({ error: 'Se requieren key y value.' });
    const secret = secretFinding(`${key} ${value}`);
    if (secret) return void res.status(422).json({ error: `No se guarda: ${secret.reason}.` });
    const written = memory.upsert({ key, value, origin: 'manual' });
    if (!written.ok) return void res.status(422).json({ error: written.reason });
    res.json({ fact: written.fact, replaced: written.replaced });
  });
  router.post('/memory/delete', (req, res) => {
    const key = text(req.body?.key);
    if (!key) return void res.status(400).json({ error: 'Se requiere key.' });
    if (!memory.remove(key)) return void res.status(404).json({ error: 'No hay un hecho con esa clave.' });
    res.json({ ok: true });
  });
  router.get('/routines', (_req, res) => {
    res.json({ routines: routines.list() });
  });
  router.post('/routines', (req, res) => {
    const name = text(req.body?.name);
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    if (!name) return void res.status(400).json({ error: 'Se requiere name.' });
    const saved = routines.save({ name, triggers: strings(req.body?.triggers), items: strings(req.body?.items) });
    if (!saved.ok) return void res.status(422).json({ error: saved.reason });
    res.json({ routine: saved.routine });
  });
  router.post('/routines/delete', (req, res) => {
    const name = text(req.body?.name);
    if (!name) return void res.status(400).json({ error: 'Se requiere name.' });
    if (!routines.remove(name)) return void res.status(404).json({ error: 'No hay una rutina con ese nombre.' });
    res.json({ ok: true });
  });
}
