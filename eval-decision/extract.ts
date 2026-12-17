/**
 * eval-decision/extract.ts — De trazas a casos.
 *
 * Lee `full.json.gz` de cada traza: `models[]` guarda por consulta la etapa, el `input` que vio el modelo (`state` + `questions`) y la respuesta. Cada consulta de un
 * punto conocido es un caso; dos consultas con el mismo estado y las mismas opciones son el mismo caso. Los casos ya escritos no se tocan: solo se agregan los nuevos.
 *
 * La propuesta de etiqueta sale de lo que pasó después (la llamada a la que lleva la consulta, `link.call`) o de una respuesta muy segura. No cuenta hasta que se
 * confirma en la UI de etiquetado.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { CHOICE_KEY, isPointId, PER_QUESTION, POINTS, STAGE_OF } from "./points.ts";
import { splitOf } from "./runner.ts";
import { appendJsonl, casesFile, DATA_DIR, loadCases } from "./store.ts";
import type { Answer, Answers, Case, PointId, Questions } from "./types.ts";

/** Lo que D1 y D2 agregan al criterio de una opción cuyo último intento falló (`buildRouteChoice`, `buildToolChoice`). */
const FAILED_MARKS = [" [the last attempt on this route failed]", " [FAILED - AVOID]"];

/** Desde aquí (o hasta 1 menos esto) una respuesta se toma como muy segura para proponer la etiqueta. */
const SURE = 0.95;

interface TraceModel {
  seq: number;
  stage: string;
  step?: string | null;
  startedAt: number;
  input?: string;
  output?: string;
  error?: unknown;
  link?: { call: string | null } | null;
}

interface TraceCall {
  id: string;
  stepId?: string;
  at?: number;
  args?: Record<string, unknown>;
  route: string;
  tool: string;
  status: string;
  verdict: string | null;
}

interface FullTrace {
  taskId: string;
  models: TraceModel[];
  snapshot?: { calls?: TraceCall[] };
}

/** La etapa de la traza de cada punto que sale directo de ella (`tool_switch` sale de D2; `is_answer`, de la sesión). */
const STAGE_TO_POINT = new Map<string, PointId>(
  Object.entries(STAGE_OF)
    .filter(([p]) => p !== "tool_switch" && p !== "is_answer")
    .map(([p, s]) => [s, p as PointId]),
);

/** Estados de una llamada que no se ejecutó porque la revisión (u otra regla previa) la frenó. */
const NOT_RUN = new Set(["args_invalid", "info_missing", "tool_rejected", "denied", "user_rejected"]);
const JOURNALED = new Set(["write_file", "edit_file", "copy_file", "move_file", "delete_file", "create_folder"]);
const UNDER_HOME = /^[a-z]:[\\/]users[\\/][^\\/]+[\\/]/i;

/**
 * ¿La escritura revisada se podía deshacer por completo? La traza no lo guarda (`undo` sale vacío). En la zona de duda de D3 se sabe: si corrió, era reversible (si no, la
 * habría rechazado). Fuera de ella no cambia la decisión de prod, pero sí la de una receta que mueva la señal: se estima como ROOT (`journaledTier`): una herramienta con diario
 * sobre rutas dentro de la carpeta del usuario.
 */
function reversibleOf(call: TraceCall | undefined, approved: number, zone: { accept: number; reject: number }): boolean | undefined {
  if (call === undefined) return undefined;
  if (approved >= zone.reject && approved < zone.accept) return !NOT_RUN.has(call.status);
  if (!JOURNALED.has(call.tool)) return false;
  const paths = Object.values(call.args ?? {}).filter((v): v is string => typeof v === "string" && /^[a-z]:[\\/]/i.test(v));
  return paths.length > 0 && paths.every((v) => UNDER_HOME.test(v));
}

/** Herramientas que ROOT ya había sacado del paso por fallar en esta ruta: las que fallaron antes en el mismo paso y ruta y no están entre las opciones. */
function excludedOf(m: TraceModel, state: string, options: readonly string[], calls: readonly TraceCall[]): string[] {
  const route = state.match(/^Route: (\S+)/m)?.[1];
  if (route === undefined || !m.step) return [];
  const failed = calls.filter((c) => c.stepId === m.step && c.route === route && (c.at ?? 0) < m.startedAt && (c.status !== "ok" || c.verdict === "rejected"));
  return [...new Set(failed.map((c) => c.tool))].filter((t) => !options.includes(t));
}

export function caseId(point: PointId, state: string, options: readonly string[], failed: readonly string[], question?: unknown): string {
  const extra = question === undefined ? "" : `\n${JSON.stringify(question)}`;
  const h = createHash("sha1").update(`${state}\n${JSON.stringify(options)}\n${JSON.stringify(failed)}${extra}`).digest("hex").slice(0, 12);
  return `${point}-${h}`;
}

function parseJson(text: string | undefined): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Opciones ofrecidas y marcadas como fallidas: en D1 y D2 son las claves de la pregunta `choice`; en el resto, las etiquetas del punto. */
function optionsOf(point: PointId, questions: Questions): { options: string[]; failed: string[] } {
  const key = CHOICE_KEY[point];
  if (key === undefined) return { options: [...POINTS[point].labels(null as never)], failed: [] };
  const q = questions[key];
  if (q === undefined || q.type !== "choice") return { options: [], failed: [] };
  const options = Object.keys(q.criteria);
  const failed = options.filter((o) => FAILED_MARKS.some((m) => q.criteria[o].endsWith(m)));
  return { options, failed };
}

/** Propuesta de etiqueta a partir de la llamada siguiente o de una respuesta muy segura. */
function proposalOf(point: PointId, c: Omit<Case, "proposal">, call: TraceCall | undefined): Case["proposal"] {
  const p = POINTS[point];
  const signals = p.prodSignals(c.prod.answers, c as Case);
  const outcome = p.decide(signals, p.zones, c as Case);
  const went = call === undefined ? null : `${call.status}${call.verdict ? `/${call.verdict}` : ""}`;

  if (point === "route" || point === "tool") {
    const chosen = point === "route" ? call?.route : call?.tool;
    if (call !== undefined && chosen === outcome) {
      if (call.status === "ok" && call.verdict === "approved") return { label: outcome, why: `la llamada siguiente (${call.id}) salió bien: ${went}` };
      return { label: null, why: `la llamada siguiente (${call.id}) con ${outcome} terminó ${went}: ¿era otra opción?` };
    }
  }
  if (point === "review" && call !== undefined && outcome === "approved") {
    if (call.status === "ok" && call.verdict === "approved") return { label: "approved", why: `aprobó y la llamada (${call.id}) salió bien` };
    return { label: null, why: `aprobó y la llamada (${call.id}) terminó ${went}` };
  }

  const values = Object.values(signals).filter((v) => Number.isFinite(v));
  // Segura: cada señal cerca de 0 o de 1 y la decisión no cambia al llevarlas a 0 o 1 (una señal de 0,98 con el corte en 0,99 no es un «no» seguro).
  const snapped = Object.fromEntries(Object.entries(signals).map(([k, v]) => [k, v >= 0.5 ? 1 : 0]));
  const sure =
    point === "route" || point === "tool"
      ? Math.max(...values) >= SURE
      : values.every((v) => v >= SURE || v <= 1 - SURE) && p.decide(snapped, p.zones, c as Case) === outcome;
  if (values.length > 0 && sure) return { label: outcome, why: `respuesta muy segura (${values.map((v) => v.toFixed(2)).join(", ")})` };
  return null;
}

/** Los casos de una traza (sin deduplicar). */
export function casesOfTrace(trace: FullTrace, traceName: string): Case[] {
  const callList = trace.snapshot?.calls ?? [];
  const calls = new Map(callList.map((c) => [c.id, c]));
  const out: Case[] = [];
  for (const m of trace.models) {
    const point = STAGE_TO_POINT.get(m.stage);
    if (point === undefined || m.error) continue;
    const input = parseJson(m.input) as { state?: string; questions?: Questions } | null;
    const output = parseJson(m.output) as { answers?: Record<string, Answer> } | null;
    if (typeof input?.state !== "string" || input.questions === undefined || output?.answers === undefined) continue;
    const call = m.link?.call ? calls.get(m.link.call) : undefined;
    const origin = { trace: traceName, seq: m.seq, at: m.startedAt, taskId: trace.taskId };
    const key = PER_QUESTION[point];
    if (key !== undefined) {
      // Una pregunta por elemento: un caso por pregunta, con la clave del punto.
      const options = [...POINTS[point].labels(null as never)];
      for (const [k, q] of Object.entries(input.questions)) {
        const ans = output.answers[k];
        if (ans === undefined) continue;
        const one: Omit<Case, "proposal"> = {
          id: caseId(point, input.state, options, [], q),
          point,
          state: input.state,
          options,
          failed: [],
          captured: { [key]: q } as Questions,
          prod: { answers: { [key]: ans } as Answers },
          origin,
        };
        out.push({ ...one, proposal: proposalOf(point, one, undefined) });
      }
      continue;
    }
    const { options, failed } = optionsOf(point, input.questions);
    if (options.length < 2 && point !== "tool") continue;
    let flags: Case["flags"];
    if (point === "review") {
      const approved = (output.answers.review as { probabilities?: Record<string, number> } | undefined)?.probabilities?.approved ?? Number.NaN;
      const reversible = reversibleOf(call, approved, POINTS.review.zones.approved);
      if (reversible !== undefined) flags = { reversible };
    }
    const base: Omit<Case, "proposal"> = {
      id: caseId(point, input.state, options, failed),
      point,
      state: input.state,
      options,
      failed,
      captured: input.questions,
      prod: { answers: output.answers as Answers },
      origin,
      ...(flags ? { flags } : {}),
    };
    if (options.length >= 2) out.push({ ...base, proposal: proposalOf(point, base, call) });
    if (point === "tool") {
      // R2: con herramientas sacadas por fallar, la misma consulta decide además si la elegida alcanza o se cambia de ruta.
      const excluded = excludedOf(m, input.state, options, callList);
      if (excluded.length > 0 && options.length >= 1) {
        const sw: Omit<Case, "proposal"> = { ...base, id: caseId("tool_switch", input.state, options, failed), point: "tool_switch", flags: { excluded } };
        out.push({ ...sw, proposal: null });
      }
    }
  }
  return out;
}

/** Lee todas las trazas y agrega los casos nuevos. Devuelve cuántos había y cuántos se agregaron por punto. */
export function extractAll(tracesDir: string, base = DATA_DIR): Record<string, { before: number; added: number }> {
  const byPoint = new Map<PointId, Case[]>();
  const dirs = existsSync(tracesDir) ? readdirSync(tracesDir).sort() : [];
  for (const dir of dirs) {
    const file = join(tracesDir, dir, "full.json.gz");
    if (!existsSync(file)) continue;
    let trace: FullTrace;
    try {
      trace = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as FullTrace;
    } catch {
      continue;
    }
    if (!Array.isArray(trace.models)) continue;
    for (const c of casesOfTrace(trace, dir)) {
      if (!isPointId(c.point)) continue;
      const list = byPoint.get(c.point) ?? [];
      list.push(c);
      byPoint.set(c.point, list);
    }
  }
  const summary: Record<string, { before: number; added: number }> = {};
  for (const point of Object.keys(POINTS) as PointId[]) {
    const existing = loadCases(point, base);
    const seen = new Set(existing.map((c) => c.id));
    const fresh: Case[] = [];
    for (const c of byPoint.get(point) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      fresh.push(c);
    }
    for (const split of ["dev", "holdout"] as const) appendJsonl(casesFile(point, "real", split, base), fresh.filter((c) => splitOf(c) === split));
    summary[point] = { before: existing.length, added: fresh.length };
  }
  return summary;
}
