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
import { appendJsonl, CASES_DIR, casesFile, loadCases } from "./store.ts";
import type { Answer, Answers, Case, PointId, Questions } from "./types.ts";

/** Lo que D1 y D2 agregan al criterio de una opción cuyo último intento falló (`buildRouteChoice`, `buildToolChoice`). */
const FAILED_MARKS = [" [the last attempt on this route failed]", " [FAILED - AVOID]"];

/** Desde aquí (o hasta 1 menos esto) una respuesta se toma como muy segura para proponer la etiqueta. */
const SURE = 0.95;

interface TraceModel {
  seq: number;
  stage: string;
  startedAt: number;
  input?: string;
  output?: string;
  error?: unknown;
  link?: { call: string | null } | null;
}

interface TraceCall {
  id: string;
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

const STAGE_TO_POINT = new Map<string, PointId>(Object.entries(STAGE_OF).map(([p, s]) => [s, p as PointId]));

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
  const calls = new Map((trace.snapshot?.calls ?? []).map((c) => [c.id, c]));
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
    if (options.length < 2) continue;
    const base: Omit<Case, "proposal"> = {
      id: caseId(point, input.state, options, failed),
      point,
      state: input.state,
      options,
      failed,
      captured: input.questions,
      prod: { answers: output.answers as Answers },
      origin,
    };
    out.push({ ...base, proposal: proposalOf(point, base, call) });
  }
  return out;
}

/** Lee todas las trazas y agrega los casos nuevos. Devuelve cuántos había y cuántos se agregaron por punto. */
export function extractAll(tracesDir: string, casesDir = CASES_DIR): Record<string, { before: number; added: number }> {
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
    const existing = loadCases(point, casesDir);
    const seen = new Set(existing.map((c) => c.id));
    const fresh: Case[] = [];
    for (const c of byPoint.get(point) ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      fresh.push(c);
    }
    appendJsonl(casesFile(point, casesDir), fresh);
    summary[point] = { before: existing.length, added: fresh.length };
  }
  return summary;
}
