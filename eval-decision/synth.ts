/**
 * eval-decision/synth.ts — Casos desde entradas: los sintéticos (`data/synthetic/inputs/`) y los reales que no quedan en una traza de tarea (`data/real/inputs/`, la sesión).
 *
 * Una entrada es lo que el motor le pasaría al constructor de la consulta (`DECISION_PROMPTS.build*`), más la etiqueta. El estado y las preguntas los arma el código de
 * ROOT, así que un caso sintético no queda viejo: si cambia un prompt, `synth` lo regenera con el texto nuevo y las mismas entradas. La respuesta de «prod» es la del
 * modelo con esas preguntas (sale de la caché si ya se preguntó).
 *
 * Formato de cada línea: `{ id, split: "dev" | "holdout", label, accept?, note?, input }`; `label: "?"` marca un caso ambiguo. `input` según el punto (`INPUTS`).
 */

import { DECISION_PROMPTS } from "../src/core/models/prompts.ts";
import type { DecisionAttempt } from "../src/core/contracts.ts";
import { EXECUTABLE_ROUTES, type ExecutableRoute } from "../src/core/types/routes.ts";
import { CHOICE_KEY, MESSAGE_ROUTES, PER_QUESTION, POINTS } from "./points.ts";
import { join } from "node:path";
import { appendJsonl, casesFile, DATA_DIR, inputsFile, loadCases, loadLabels, readJsonl, saveLabel, writeText } from "./store.ts";
import type { Answers, Case, PointId, Questions, Source, Split } from "./types.ts";

export interface InputRow {
  readonly id: string;
  readonly split: Split;
  readonly label: string;
  readonly accept?: readonly string[];
  readonly note?: string;
  readonly input: Record<string, unknown>;
}

interface Built {
  readonly state: string;
  readonly questions: Questions;
  readonly options: readonly string[];
  readonly failed?: readonly string[];
  readonly flags?: Case["flags"];
}

const FAILED_MARKS = [" [the last attempt on this route failed]", " [FAILED - AVOID]"];
const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || v === "") throw new Error(`falta '${name}'`);
  return v;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Herramientas de cada ruta con el criterio que ROOT le muestra a D2, tomadas del caso real con más opciones de esa ruta. */
export function toolCatalog(base = DATA_DIR): Map<string, { name: string; description: string }[]> {
  const best = new Map<string, Case>();
  for (const c of loadCases("tool", base)) {
    const route = c.state.match(/^Route: (\S+)/m)?.[1];
    if (route === undefined || (best.get(route)?.options.length ?? 0) >= c.options.length) continue;
    best.set(route, c);
  }
  const out = new Map<string, { name: string; description: string }[]>();
  for (const [route, c] of best) {
    const q = c.captured.selected_tool;
    if (q?.type !== "choice") continue;
    out.set(
      route,
      c.options.map((name) => {
        let d = q.criteria[name];
        for (const m of FAILED_MARKS) if (d.endsWith(m)) d = d.slice(0, -m.length);
        return { name, description: d };
      }),
    );
  }
  return out;
}

/** Rutas que D1 ofrece cuando todas tienen herramientas (`agents` no tiene ninguna en esta PC). */
const ROUTES: readonly ExecutableRoute[] = EXECUTABLE_ROUTES.filter((r) => r !== "agents");

/** Intentos fallidos del marco de D1/D2: `{ route, tool, text }`. */
const attemptsOf = (v: unknown): DecisionAttempt[] =>
  (Array.isArray(v) ? v : []).map((a: Record<string, unknown>) => ({ route: String(a.route ?? ""), tool: String(a.tool ?? ""), failed: true, text: String(a.text ?? "") }));

/** Una pregunta por elemento (`k0`, `r0`, `b0`): un solo elemento por caso, con la clave del punto. */
function single(point: PointId, built: { state: string; questions: Record<string, unknown> }): Built {
  const key = PER_QUESTION[point] as string;
  const q = Object.values(built.questions)[0];
  return { state: built.state, questions: { [key]: q } as Questions, options: POINTS[point].labels(null as never) };
}

const binary = (point: PointId, built: { state: string; questions: Record<string, unknown> }): Built => ({
  state: built.state,
  questions: built.questions as Questions,
  options: POINTS[point].labels(null as never),
});

/** Cómo se arma la consulta de cada punto a partir de su entrada, con el constructor de ROOT. */
export function buildCase(point: PointId, input: Record<string, unknown>, catalog: Map<string, { name: string; description: string }[]>): Built {
  const P = DECISION_PROMPTS;
  switch (point) {
    case "first_query": {
      const b = P.buildFirstQuery({ request: str(input.request, "request") });
      return { state: b.state, questions: b.questions as Questions, options: ["chat", "single", "multi"] };
    }
    case "continuation":
      return binary(point, P.buildContinuation({ previous: { request: str(input.previousRequest, "previousRequest"), answer: str(input.previousAnswer, "previousAnswer") }, request: str(input.request, "request") }));
    case "completion":
      return binary(point, P.buildCompletionCheck({ view: str(input.view, "view") }));
    case "coverage":
      return binary(point, P.buildCoverage({ request: str(input.request, "request"), list: strs(input.list) }));
    case "is_answer":
      return binary(point, P.buildIsAnswer({ question: str(input.question, "question"), message: str(input.message, "message") }));
    case "message_route": {
      const b = P.buildMessageRoute({ request: str(input.request, "request"), items: strs(input.items), message: str(input.message, "message") });
      return { state: b.state, questions: b.questions as Questions, options: [...MESSAGE_ROUTES] };
    }
    case "item_kind":
      return single(point, P.buildItemKind({ request: str(input.request, "request"), items: [str(input.item, "item")] }));
    case "read_relevance":
      return single(point, P.buildReadSelection({ task: str(input.task, "task"), reads: [{ label: str(input.label, "label"), text: str(input.text, "text") }] }));
    case "dependency":
      return single(point, P.buildDependencies({ request: str(input.request, "request"), blocked: str(input.blocked, "blocked"), items: [str(input.item, "item")] }));
    case "route": {
      const routes = (input.routes ? strs(input.routes) : [...ROUTES]) as ExecutableRoute[];
      const attempts = attemptsOf(input.attempts);
      const b = P.buildRouteChoice({ step: str(input.step, "step"), request: str(input.request, "request"), routes, done: strs(input.done), attempts, lastResult: null, userInput: [], env: [] });
      const q = b.questions.route as { criteria: Record<string, string> };
      return { state: b.state, questions: b.questions as Questions, options: routes, failed: routes.filter((r) => FAILED_MARKS.some((m) => q.criteria[r].endsWith(m))) };
    }
    case "tool":
    case "tool_switch": {
      const route = str(input.route, "route") as ExecutableRoute;
      const all = catalog.get(route);
      if (all === undefined) throw new Error(`sin catálogo de herramientas para la ruta '${route}'`);
      const exclude = strs(input.exclude);
      const tools = all.filter((t) => !exclude.includes(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: {} }));
      const attempts = attemptsOf(input.attempts).map((a) => ({ ...a, route }));
      const b = P.buildToolChoice({ step: str(input.step, "step"), route, tools, done: strs(input.done), attempts, lastResult: null, userInput: strs(input.userInput), env: [] });
      const q = b.questions.selected_tool as { criteria: Record<string, string> };
      const options = tools.map((t) => t.name);
      return {
        state: b.state,
        questions: b.questions as Questions,
        options,
        failed: options.filter((o) => FAILED_MARKS.some((m) => q.criteria[o].endsWith(m))),
        ...(point === "tool_switch" ? { flags: { excluded: exclude } } : {}),
      };
    }
    case "review": {
      const b = P.buildArgsReview({
        candidate: { route: str(input.route, "route"), tool: str(input.tool, "tool"), description: "", schema: "", args: JSON.stringify(input.args ?? {}) },
        step: str(input.step, "step"),
        stepFailures: strs(input.stepFailures),
        userInput: strs(input.userInput),
      });
      return { state: b.state, questions: b.questions as Questions, options: ["approved", "args_invalid", "info_missing"], flags: { reversible: input.reversible === true } };
    }
    case "verify": {
      const b = P.buildResultVerification({ criterion: str(input.step, "step"), call: str(input.call, "call"), done: [], userInput: strs(input.userInput), recent: [] });
      return { state: b.state, questions: b.questions as Questions, options: ["approved", "no_usable_data", "not_accomplished"] };
    }
  }
}

export type Asker = (state: string, questions: Questions) => Promise<{ answers: Answers }>;

/**
 * Arma los casos de un punto desde sus entradas. Sintéticos: reescribe `data/synthetic/<split>/<punto>.jsonl` entero (las entradas mandan). Reales: agrega solo los que no
 * estaban (un caso real no se reescribe). En los dos, guarda la etiqueta de cada entrada como de Claude si cambió.
 */
export async function synthPoint(point: PointId, source: Source, ask: Asker, base = DATA_DIR, folder?: string): Promise<{ cases: number; written: number; skipped: string[] }> {
  const rows = readJsonl<InputRow>(inputsFile(point, source, base, folder));
  if (rows.length === 0) return { cases: 0, written: 0, skipped: [] };
  const skipped: string[] = [];
  const catalog = point === "tool" || point === "tool_switch" ? toolCatalog(base) : new Map();
  const existing = new Map(loadCases(point, base).map((c) => [c.id, c]));
  const labelsDir = join(base, "labels");
  const labels = loadLabels(point, labelsDir);
  const bySplit: Record<Split, Case[]> = { dev: [], holdout: [] };
  for (const row of rows) {
    const id = folder === undefined ? `${point}-${source === "synthetic" ? "s" : "r"}-${row.id}` : `${point}-${folder}-${row.id}`;
    // Una entrada inválida se saltea y se avisa: no frena al resto del archivo.
    let built: Built;
    try {
      built = buildCase(point, row.input, catalog);
    } catch (e) {
      skipped.push(`${row.id}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const labelsOk = [...(row.label === "?" ? [] : [row.label]), ...(row.accept ?? [])];
    const allowed = POINTS[point].labels({ options: built.options } as Case);
    const bad = labelsOk.find((l) => !allowed.includes(l));
    if (bad !== undefined) {
      skipped.push(`${row.id}: '${bad}' no es opción (${allowed.join(", ")})`);
      continue;
    }
    if (CHOICE_KEY[point] !== undefined && built.options.length < 1) {
      skipped.push(`${row.id}: sin opciones`);
      continue;
    }
    if (row.split !== "dev" && row.split !== "holdout") {
      skipped.push(`${row.id}: split tiene que ser dev o holdout, no '${row.split}'`);
      continue;
    }
    const prev = existing.get(id);
    const same = prev !== undefined && prev.state === built.state && JSON.stringify(prev.captured) === JSON.stringify(built.questions);
    let answers: Answers;
    if (same) answers = prev.prod.answers;
    else {
      // Sin respuesta del modelo (apagado o caído) la entrada se saltea y se avisa; el resto del archivo sigue. Un caso sintético que ya existía se conserva como
      // estaba, para no perderlo al reescribir el archivo; uno nuevo queda para la próxima corrida con el modelo.
      try {
        answers = (await ask(built.state, built.questions)).answers;
      } catch (e) {
        skipped.push(`${row.id}: ${e instanceof Error ? e.message : String(e)}${prev !== undefined ? " (se conserva el caso anterior)" : ""}`);
        if (prev !== undefined && source === "synthetic") {
          const { source: _s, split: _sp, folder: _f, ...stored } = prev;
          bySplit[row.split].push(stored);
        }
        continue;
      }
    }
    const c: Case = {
      id,
      point,
      state: built.state,
      options: built.options,
      failed: built.failed ?? [],
      captured: built.questions,
      prod: { answers },
      origin: { trace: source === "synthetic" ? "synthetic" : "session", seq: 0, at: 0, taskId: `${folder ?? source}-${row.id}` },
      proposal: null,
      ...(built.flags ? { flags: built.flags } : {}),
    };
    bySplit[row.split].push(c);
    const label = row.label === "?" ? null : row.label;
    const old = labels.get(id);
    const accept = row.accept && row.accept.length > 0 ? [row.label, ...row.accept] : undefined;
    if (old === undefined || old.label !== label || old.note !== row.note || JSON.stringify(old.accept) !== JSON.stringify(accept)) {
      saveLabel(point, { id, label, ...(accept ? { accept } : {}), ...(label === null ? { ambiguous: true } : {}), source: "claude", ...(row.note ? { note: row.note } : {}), at: new Date().toISOString() }, labelsDir);
    }
  }
  let written = 0;
  for (const split of ["dev", "holdout"] as const) {
    const file = casesFile(point, source, split, base, folder);
    if (source === "synthetic") {
      writeText(file, bySplit[split].map((c) => `${JSON.stringify(c)}\n`).join(""));
      written += bySplit[split].length;
    } else {
      const fresh = bySplit[split].filter((c) => !existing.has(c.id));
      appendJsonl(file, fresh);
      written += fresh.length;
    }
  }
  return { cases: rows.length, written, skipped };
}
