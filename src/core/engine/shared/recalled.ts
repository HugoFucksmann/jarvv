/**
 * JARVIS Core — Escritura idempotente de `recalled` en `TaskContext`.
 *
 * Los aportes de memoria externa (`user_memory`) y el hilo de la tarea anterior (`thread`) entran al contexto
 * por `apply` sin duplicar `(source, key)`.
 */

import type { Op, RecalledInput, TaskContext } from "../../ctx/index.ts";
import type { UserEnvironment } from "../../environment.ts";
import { RECALLED_SOURCE_POLICY } from "../../recalledPolicy.ts";
import type { EngineEnv } from "./env.ts";

/** Registra aportes nuevos en `recalled` en un único lote de `apply`, omitiendo `(source, key)` ya presentes. */
export function recordRecalled(ctx: TaskContext, entries: readonly RecalledInput[]): void {
  if (ctx.isClosed() || entries.length === 0) return;
  const existing = ctx.find("recalled", {});
  const seen = new Set(existing.map((r) => `${r.source}\u0000${r.key}`));
  const ops: Op[] = [];
  for (const entry of entries) {
    const k = `${entry.source}\u0000${entry.key}`;
    if (seen.has(k)) continue;
    seen.add(k);
    ops.push({ op: "add", target: "recalled", value: entry });
  }
  if (ops.length > 0 && !ctx.isClosed()) {
    ctx.apply(ops);
  }
}

/** Las carpetas de esta PC que el modelo puede necesitar, en el orden en que se le muestran (`ENV`). */
const ENVIRONMENT_KEYS = ["home", "desktop", "documents", "downloads"] as const;

/**
 * Lo que el modelo necesita saber de esta PC, como aportes de `recalled` (fuente `environment`): la carpeta personal (de ahí salen el usuario, la unidad y el formato de Windows) y las
 * carpetas conocidas con su ruta REAL (pueden estar en OneDrive). Son datos que el modelo no puede saber y que debe copiar tal cual: con solo `user=` armaba `/Users/hugof/Desktop` (macOS)
 * y `~/Escritorio` (tradujo «escritorio»), y la tarea escribía en una carpeta que no era (traza `1nlz`). Las que no se pudieron consultar no van.
 */
export function environmentEntries(environment: UserEnvironment): RecalledInput[] {
  const entries: RecalledInput[] = [];
  for (const key of ENVIRONMENT_KEYS) {
    const value = environment[key];
    if (typeof value === "string" && value.trim() !== "") entries.push({ stepId: null, source: "environment", key, value: value.trim(), from: null });
  }
  return entries;
}

/** Al iniciar la tarea: el entorno entra al contexto una sola vez, congelado en el log de la tarea. */
export async function recordEnvironment(env: EngineEnv): Promise<void> {
  if (env.ctx.isClosed() || env.runtime.cancelled) return;
  const environment = await env.deps.environment();
  if (env.ctx.isClosed() || env.runtime.cancelled) return;
  recordRecalled(env.ctx, environmentEntries(environment));
}

/** Consulta el proveedor de memoria externa con `text` y registra los hechos nuevos en `recalled`. */
export async function recordUserMemory(env: EngineEnv, text: string, stepId: string | null): Promise<void> {
  if (!env.memory || env.runtime.cancelled || env.ctx.isClosed()) return;
  const limit = RECALLED_SOURCE_POLICY.user_memory.maxPerPrompt;
  const facts = await env.memory.recall(text, limit);
  if (env.runtime.cancelled || env.ctx.isClosed() || facts.length === 0) return;
  recordRecalled(
    env.ctx,
    facts.map((f) => ({
      stepId,
      source: "user_memory" as const,
      key: f.key,
      value: f.value,
      from: null,
    })),
  );
}

/** Al iniciar la tarea: escribe en `recalled` los hechos del usuario para el `request` y, si hay hilo activo, ambas entradas de `thread`. */
export async function recordInitialRecalled(env: EngineEnv): Promise<void> {
  const entries: RecalledInput[] = [];
  if (env.memory && !env.runtime.cancelled && !env.ctx.isClosed()) {
    const facts = await env.memory.recall(env.ctx.task.request, RECALLED_SOURCE_POLICY.user_memory.maxPerPrompt);
    for (const f of facts) {
      entries.push({ stepId: null, source: "user_memory", key: f.key, value: f.value, from: null });
    }
  }
  if (env.runtime.cancelled || env.ctx.isClosed()) return;
  if (env.state.thread !== null) {
    const from = env.deps.previousTaskId ?? null;
    entries.push(
      { stepId: null, source: "thread", key: "previous_request", value: env.state.thread.request, from },
      { stepId: null, source: "thread", key: "previous_answer", value: env.state.thread.answer, from },
    );
    // Lo que dejó la tarea anterior (archivos, URL, hallazgos, la respuesta completa): solo con hilo.
    entries.push(...(env.deps.sessionEntities?.previous ?? []));
  }
  // Lo que el pedido nombra de tareas más viejas: siempre (coincidencia de palabras, `session/entities.ts`).
  entries.push(...(env.deps.sessionEntities?.matched ?? []));
  recordRecalled(env.ctx, entries);
}
