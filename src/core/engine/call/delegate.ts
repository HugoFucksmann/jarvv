/**
 * JARVIS Core — Argumentos de un agente externo, armados por código (doc de rediseño 03 §3.1 y §6). El generativo no redacta el encargo: un 4B que le escribe el brief a un
 * modelo más capaz suma latencia y pierde información. La entrada es una plantilla fija:
 *
 *   goal       el objetivo del ítem del plan (el paso)
 *   request    el pedido literal del usuario
 *   findings   los hallazgos de la tarea (`ítem => respuesta`)
 *   entities   las rutas y direcciones que la tarea ya conoce (de lo que escribió el usuario y del pedido)
 *   workdir    la carpeta de trabajo: la primera carpeta que existe entre lo que escribió el usuario (lo más nuevo primero), el pedido y el paso; si no, la de la configuración
 *   permission, network, maxMinutes, model   el sobre por defecto de la configuración (el usuario lo ve al aprobar)
 *
 * No va: la memoria del usuario, el entorno ni ningún secreto.
 *
 * **Continuación por código** (§6): si la última llamada del paso a la misma herramienta quedó viva (`status: running`) o preguntando (`status: waiting_input`), los argumentos son
 * `{ pid }` o `{ pid, input }` con la respuesta del usuario a esa pregunta, sin pasar por el generador.
 */

import type { TaskContext } from "../../ctx/index.ts";
import { answersOf, findingsOf, isNoteKey, userInputOf } from "../../ctx/index.ts";
import type { AgentDefaults } from "../../contracts.ts";
import type { DiskView } from "../../types/disk.ts";
import { processAnswerText } from "../shared/ask.ts";
import { urlsIn } from "./precheck/sources.ts";


/** El sobre si la configuración no da otro. */
export const AGENT_DEFAULTS: AgentDefaults = { permission: "edit", network: false, maxMinutes: 20, workdir: "", model: "" };

const WIN_PATH = /[a-z]:\\[^\s"'<>|,;*?]*/gi;
const MAX_FINDINGS = 12;
const MAX_ENTITIES = 12;

const trimPath = (p: string): string => p.replace(/[.)\]]+$/, "").replace(/\\+$/, "");

/** Las rutas y direcciones de un texto, en orden de aparición. */
function entitiesIn(text: string): { kind: "path" | "url"; value: string }[] {
  const paths = (text.match(WIN_PATH) ?? []).map(trimPath).filter((p) => p.length > 3);
  return [...paths.map((value) => ({ kind: "path" as const, value })), ...urlsIn(text).map((value) => ({ kind: "url" as const, value }))];
}

/** Lo que el usuario escribió, lo más nuevo primero, y después el pedido y el paso. */
function textsByRecency(ctx: TaskContext, goal: string): string[] {
  const user = userInputOf(ctx.snapshot())
    .map((u) => u.text)
    .reverse();
  return [...user, ctx.task.request, goal];
}

/**
 * `{ pid }` o `{ pid, input }` si la última llamada del paso a esta herramienta quedó viva o preguntando; `null` si hay que lanzar. El `pid` es el número del encargo que
 * dio el proveedor (no un proceso del sistema): con el mismo nombre que en `run_command`, la respuesta del usuario sigue el camino de las de un proceso
 * (`inputAnswersProcess`: no se le vuelve a pedir aprobarla).
 */
export function continuationArgs(ctx: TaskContext, stepId: string, tool: string): Record<string, unknown> | null {
  const last = ctx.find("calls", { stepId, tool }).at(-1);
  if (last === undefined || last.summary === null) return null;
  const state = /^\s*status:\s*(running|waiting_input)\b/i.exec(last.summary)?.[1]?.toLowerCase();
  const pid = /\bpid:\s*(\d+)/i.exec(last.summary)?.[1];
  if (state === undefined || pid === undefined) return null;
  if (state === "running") return { pid: Number(pid) };
  // La respuesta del usuario a esa pregunta (hecho `answer_<paso>_<n>_p<pid>`, `pregunta -> respuesta`), posterior a la llamada.
  const answer = answersOf(ctx.snapshot().facts, stepId)
    .filter((a) => a.key.endsWith(`_p${pid}`) && a.at >= last.at && a.value !== null)
    .map((a) => processAnswerText(a.value ?? ""))
    .filter((v): v is string => v !== null)
    .at(-1);
  return answer === undefined ? { pid: Number(pid) } : { pid: Number(pid), input: answer };
}

/** Los argumentos de lanzamiento de un agente para el paso. */
export function launchArgs(ctx: TaskContext, goal: string, defaults: AgentDefaults, disk: DiskView): Record<string, unknown> {
  const texts = textsByRecency(ctx, goal);
  const seen = new Set<string>();
  const entities: { kind: "path" | "url"; value: string }[] = [];
  for (const text of texts) {
    for (const e of entitiesIn(text)) {
      const key = `${e.kind}:${e.value.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entities.push(e);
    }
  }
  const isDir = (p: string): boolean => {
    try {
      return disk.exists(p) && disk.isDirectory(p);
    } catch {
      return false;
    }
  };
  const workdir = entities.find((e) => e.kind === "path" && isDir(e.value))?.value ?? defaults.workdir;
  const findings = findingsOf(ctx.snapshot())
    .slice(-MAX_FINDINGS)
    .map((f) => `${f.goal} => ${f.finding}`);
  // Las notas del buzón (doc 05 §4): `claude -p` no recibe nada mientras trabaja, así que la corrección llega en el encargo siguiente.
  const facts = ctx.snapshot().facts;
  const notes = Object.keys(facts)
    .filter(isNoteKey)
    .map((k) => facts[k].value)
    .filter((v): v is string => v !== null);
  return {
    goal,
    request: ctx.task.request,
    ...(notes.length === 0 ? {} : { notes }),
    findings,
    entities: entities.slice(0, MAX_ENTITIES),
    workdir,
    permission: defaults.permission,
    network: defaults.network,
    maxMinutes: defaults.maxMinutes,
    ...(defaults.model === "" ? {} : { model: defaults.model }),
  };
}
