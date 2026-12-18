/**
 * eval-decision/live.ts — Corrida real: tareas fijas contra un ROOT en marcha, para confirmar que lo que gana en el eval también anda en la ejecución.
 *
 * El eval mide una decisión aislada con el estado congelado; una variante que acierta más casos puede igual empeorar una tarea (otra decisión cambia el estado
 * que ven las siguientes, o el error que arregla no era el que pesaba). Por eso, antes y después de pasar una variante a ROOT, se corren las mismas tareas y se
 * comparan:
 *
 * - **Resultado de cada tarea**: estado final, archivos que debían quedar (y con qué texto) y frases que la respuesta tenía que decir.
 * - **Decisiones en la ejecución**: lo que eligió D0, las rutas y herramientas que usaron las llamadas aprobadas y, con mensajes durante la tarea, a dónde los mandó
 *   la sesión (`message_route`).
 * - **Costo**: tiempo, llamadas, llamadas rechazadas (cada una es un reintento de la escalera de recuperación) y preguntas al usuario.
 *
 * Cada tarea trabaja en su carpeta `<sandbox>/<id>`, que se borra y se vuelve a armar al empezar. Las aprobaciones se conceden solo si todas las rutas de la llamada
 * están dentro del sandbox; si no, se rechazan. Las tareas de `data/live/tasks.jsonl` usan `{DIR}` para su carpeta.
 *
 * Las trazas de estas corridas son casos reales nuevos: `evald extract` los agrega para etiquetar.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { casesOfTrace } from "./extract.ts";
import { prodOutcome } from "./points.ts";
import { DATA_DIR, readJsonl } from "./store.ts";

export interface LiveTask {
  readonly id: string;
  readonly about: string;
  readonly message: string;
  readonly mode?: "reactive" | "deliberative";
  /** Archivos a crear antes de empezar (`path` con `{DIR}`). */
  readonly setup?: readonly { readonly path: string; readonly content: string }[];
  /** Respuestas a las preguntas de la tarea, en orden. Sin respuesta disponible, la tarea se cancela (y no cumple). */
  readonly answers?: readonly string[];
  /** Mensajes que se mandan mientras la tarea corre, y a dónde tendría que mandarlos la sesión. */
  readonly followUps?: readonly { readonly afterMs: number; readonly message: string; readonly expectRoute?: string }[];
  readonly expect: {
    /** Estados finales aceptables (por defecto, `completed`). */
    readonly state?: readonly string[];
    /** Lo que tiene que decidir D0. */
    readonly firstQuery?: string;
    /** Rutas y herramientas que tienen que aparecer en alguna llamada aprobada. */
    readonly routes?: readonly string[];
    readonly tools?: readonly string[];
    /** Archivos que tienen que existir (o no, con `absent`), textos que tienen que contener y, con `equals`, el contenido exacto (sin espacios de los bordes). */
    readonly files?: readonly { readonly path: string; readonly contains?: readonly string[]; readonly equals?: string; readonly absent?: boolean }[];
    /** Frases que tiene que decir la respuesta final (sin distinguir mayúsculas). */
    readonly answer?: readonly string[];
    /**
     * Cuántas veces tiene que pedirle algo al usuario. El runner aprueba solo (dentro de la carpeta de prueba) y contesta con `answers`: sin este chequeo, una confirmación de
     * más o una pregunta de menos pasaban sin verse (corrida real del 2026-12-17: `pregunta` escribió en otra carpeta tras una confirmación aprobada sola).
     * `approvals`: confirmaciones exactas (por defecto 0). `questions`: preguntas, exactas o entre `min` y `max` (por defecto, tantas como `answers`).
     */
    readonly asks?: { readonly approvals?: number; readonly questions?: number | { readonly min: number; readonly max: number } };
  };
}

export interface Check {
  readonly what: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface LiveResult {
  readonly id: string;
  readonly taskId: string | null;
  readonly pass: boolean;
  readonly checks: readonly Check[];
  readonly state: string;
  readonly stopReason: string | null;
  readonly ms: number;
  readonly calls: number;
  readonly rejected: number;
  readonly questions: number;
  readonly approvals: number;
  /** Decisiones de la traza por punto: `punto → decisión → cantidad`. */
  readonly decisions: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly error?: string;
}

export const liveTasksFile = (base = DATA_DIR): string => join(base, "live", "tasks.jsonl");
export const defaultSandbox = (): string => join(homedir(), "Desktop", "jarvis-live");

const fill = (s: string, dir: string): string => s.replaceAll("{DIR}", dir);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();

interface Api {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
}

export function httpApi(base: string): Api {
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${base}/api/jarvis${path}`, { ...init, headers: { "content-type": "application/json" } });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ""}`);
    return body;
  };
  return { get: (p) => call(p), post: (p, b) => call(p, { method: "POST", body: JSON.stringify(b) }) };
}

interface TaskDto {
  task: { id: string; state: string; stopReason?: string | null };
  calls: { route: string; tool: string; status: string; verdict: string | null; args: Record<string, unknown> | null }[];
  result: { text: string } | null;
  waiting: { kind: "list" | "approval" | "question"; request?: { id: string; args?: Record<string, unknown> }; question?: { id: string } } | null;
}

/** Todas las rutas absolutas que aparecen en los argumentos de una llamada. */
function pathsIn(value: unknown, out: string[] = []): string[] {
  // También las rutas dentro de un comando (`Get-Content 'C:\…\x.txt' | …`): hasta la comilla, el pipe o el fin.
  if (typeof value === "string") for (const m of value.matchAll(/[a-z]:[\\/][^"'|;<>\r\n]*/gi)) out.push(m[0].trim());
  else if (Array.isArray(value)) for (const v of value) pathsIn(v, out);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) pathsIn(v, out);
  return out;
}

/** La traza completa de una tarea, por el índice de la carpeta de trazas. */
function readTrace(tracesDir: string, taskId: string): { trace: Parameters<typeof casesOfTrace>[0]; folder: string } | null {
  for (const row of readJsonl<{ taskId: string; folder: string }>(join(tracesDir, "index.jsonl")).reverse()) {
    if (row.taskId !== taskId) continue;
    const file = join(tracesDir, row.folder, "full.json.gz");
    if (!existsSync(file)) return null;
    return { trace: JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")), folder: row.folder };
  }
  return null;
}

/** Corre una tarea de punta a punta y la evalúa. */
export async function runLiveTask(task: LiveTask, opts: { api: Api; sandbox: string; tracesDir: string; timeoutMs: number; log?: (s: string) => void }): Promise<LiveResult> {
  const { api } = opts;
  const dir = join(opts.sandbox, task.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const f of task.setup ?? []) {
    const p = fill(f.path, dir);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.content, "utf8");
  }
  const checks: Check[] = [];
  const started = Date.now();
  const empty = { taskId: null, state: "error", stopReason: null, ms: 0, calls: 0, rejected: 0, questions: 0, approvals: 0, decisions: {} };

  // Una tarea a la vez: con otra en curso, el mensaje iría al enrutador de la sesión y no abriría una tarea.
  for (let i = 0; i < 120; i++) {
    const s = await api.get<{ active: unknown }>("/session");
    if (s.active === null || s.active === undefined) break;
    await sleep(1000);
  }
  const reply = await api.post<{ route: string; taskId?: string }>("/message", { message: fill(task.message, dir), channel: "api", ...(task.mode ? { mode: task.mode } : {}) });
  if (reply.route !== "new_task" || reply.taskId === undefined) return { id: task.id, pass: false, checks: [{ what: "abre una tarea", ok: false, detail: `la sesión respondió ${reply.route}` }], ...empty };
  const taskId = reply.taskId;

  const answers = [...(task.answers ?? [])];
  const followUps = [...(task.followUps ?? [])].sort((a, b) => a.afterMs - b.afterMs);
  let questions = 0;
  let approvals = 0;
  let dto: TaskDto | null = null;
  const handled = new Set<string>();
  while (Date.now() - started < opts.timeoutMs) {
    dto = await api.get<TaskDto>(`/tasks/${taskId}`);
    if (dto.task.state !== "running") break;
    while (followUps.length > 0 && Date.now() - started >= followUps[0].afterMs) {
      const f = followUps.shift()!;
      const r = await api.post<{ route: string }>("/message", { message: fill(f.message, dir), channel: "api" });
      if (f.expectRoute !== undefined) checks.push({ what: `«${f.message}» va a ${f.expectRoute}`, ok: r.route === f.expectRoute, detail: r.route });
    }
    const w = dto.waiting;
    const waitId = w?.request?.id ?? w?.question?.id ?? "";
    if (w !== null && !handled.has(waitId)) {
      handled.add(waitId);
      if (w.kind === "list") await api.post("/confirm-list", { taskId, waitId });
      else if (w.kind === "approval") {
        approvals++;
        const paths = pathsIn(w.request?.args ?? {});
        const inside = paths.length > 0 && paths.every((p) => norm(p).startsWith(norm(opts.sandbox)));
        opts.log?.(`  aprobación ${inside ? "concedida" : "rechazada"} (${paths.join(", ") || "sin rutas"})`);
        await api.post(inside ? "/approve" : "/deny", { taskId, waitId, ...(inside ? {} : { reason: "Fuera de la carpeta de prueba." }) });
      } else {
        questions++;
        const a = answers.shift();
        if (a === undefined) {
          checks.push({ what: "tiene respuesta para cada pregunta", ok: false, detail: "la tarea preguntó de más; se cancela" });
          await api.post("/cancel", { taskId });
        } else await api.post("/user-answer", { taskId, waitId, answer: fill(a, dir) });
      }
    }
    await sleep(1000);
  }
  if (dto === null || dto.task.state === "running") {
    await api.post("/cancel", { taskId }).catch(() => undefined);
    return { id: task.id, pass: false, checks: [...checks, { what: "termina a tiempo", ok: false, detail: `${opts.timeoutMs / 1000} s` }], ...empty, taskId, ms: Date.now() - started };
  }
  const ms = Date.now() - started;
  // ROOT cierra el estado antes de escribir la respuesta y la traza: se esperan unos segundos.
  for (let i = 0; i < 15 && (dto.result === null || dto.result === undefined); i++) {
    await sleep(500);
    dto = await api.get<TaskDto>(`/tasks/${taskId}`);
  }
  for (let i = 0; i < 20 && readTrace(opts.tracesDir, taskId) === null && existsSync(join(opts.tracesDir, "index.jsonl")); i++) await sleep(500);
  const e = task.expect;

  const states = e.state ?? ["completed"];
  checks.push({ what: `termina ${states.join(" o ")}`, ok: states.includes(dto.task.state), detail: `${dto.task.state}${dto.task.stopReason ? ` (${dto.task.stopReason})` : ""}` });
  const used = dto.calls.filter((c) => c.verdict === "approved");
  for (const r of e.routes ?? []) checks.push({ what: `usa la ruta ${r}`, ok: used.some((c) => c.route === r), detail: [...new Set(used.map((c) => c.route))].join(", ") || "ninguna" });
  for (const t of e.tools ?? []) checks.push({ what: `usa ${t}`, ok: used.some((c) => c.tool === t), detail: [...new Set(used.map((c) => c.tool))].join(", ") || "ninguna" });
  for (const f of e.files ?? []) {
    const p = fill(f.path, dir);
    const exists = existsSync(p);
    if (f.absent) {
      checks.push({ what: `no queda ${f.path}`, ok: !exists });
      continue;
    }
    checks.push({ what: `existe ${f.path}`, ok: exists });
    if (!exists) continue;
    const text = readFileSync(p, "utf8").toLowerCase();
    for (const s of f.contains ?? []) checks.push({ what: `${f.path} dice «${s}»`, ok: text.includes(s.toLowerCase()) });
    if (f.equals !== undefined) checks.push({ what: `${f.path} es exactamente «${f.equals}»`, ok: text.trim() === f.equals.toLowerCase().trim(), detail: text.trim().slice(0, 80) });
  }
  const wantApprovals = e.asks?.approvals ?? 0;
  checks.push({ what: `pide ${wantApprovals} confirmación(es)`, ok: approvals === wantApprovals, detail: String(approvals) });
  const q = e.asks?.questions ?? (task.answers ?? []).length;
  const [qMin, qMax] = typeof q === "number" ? [q, q] : [q.min, q.max];
  checks.push({ what: qMin === qMax ? `pregunta ${qMin} vez/veces` : `pregunta entre ${qMin} y ${qMax} veces`, ok: questions >= qMin && questions <= qMax, detail: String(questions) });
  const answer = (dto.result?.text ?? "").toLowerCase();
  for (const s of e.answer ?? []) checks.push({ what: `la respuesta dice «${s}»`, ok: answer.includes(fill(s, dir).toLowerCase()) });

  // Decisiones de la traza: lo que decidió ROOT en cada consulta, con los umbrales de hoy.
  const decisions: Record<string, Record<string, number>> = {};
  const found = readTrace(opts.tracesDir, taskId);
  if (found !== null) {
    for (const c of casesOfTrace(found.trace, found.folder)) {
      const d = prodOutcome(c);
      (decisions[c.point] ??= {})[d] = (decisions[c.point]?.[d] ?? 0) + 1;
    }
  }
  if (e.firstQuery !== undefined) {
    const d0 = Object.keys(decisions.first_query ?? {});
    checks.push({ what: `D0 decide ${e.firstQuery}`, ok: d0.length === 1 && d0[0] === e.firstQuery, detail: found === null ? "sin traza" : d0.join(", ") || "sin consulta" });
  }
  return {
    id: task.id,
    taskId,
    pass: checks.every((c) => c.ok),
    checks,
    state: dto.task.state,
    stopReason: dto.task.stopReason ?? null,
    ms,
    calls: dto.calls.length,
    rejected: dto.calls.filter((c) => c.verdict === "rejected").length,
    questions,
    approvals,
    decisions,
  };
}

export interface LiveRun {
  readonly label: string;
  readonly at: string;
  readonly results: readonly LiveResult[];
}

const secs = (ms: number) => `${Math.round(ms / 100) / 10} s`;

/** El reporte de una corrida en Markdown. */
export function renderLive(run: LiveRun): string {
  const pass = run.results.filter((r) => r.pass).length;
  const out = [
    `# Corrida real · ${run.label}`,
    "",
    `${run.at} · ${pass}/${run.results.length} tareas cumplen · ${secs(run.results.reduce((t, r) => t + r.ms, 0))} en total`,
    "",
    "| Tarea | Cumple | Estado | Tiempo | Llamadas | Rechazadas | Preguntas | Confirmaciones | Falló |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of run.results) {
    const bad = r.checks.filter((c) => !c.ok).map((c) => `${c.what}${c.detail ? ` (${c.detail})` : ""}`);
    out.push(`| ${r.id} | ${r.pass ? "✔" : "✖"} | ${r.state}${r.stopReason ? ` (${r.stopReason})` : ""} | ${secs(r.ms)} | ${r.calls} | ${r.rejected} | ${r.questions} | ${r.approvals ?? 0} | ${r.error ?? bad.join("; ")} |`);
  }
  out.push("", "## Decisiones en las trazas", "");
  const points = new Map<string, Record<string, number>>();
  for (const r of run.results) for (const [p, ds] of Object.entries(r.decisions)) for (const [d, n] of Object.entries(ds)) (points.get(p) ?? points.set(p, {}).get(p)!)[d] = (points.get(p)?.[d] ?? 0) + n;
  for (const [p, ds] of points) out.push(`- **${p}**: ${Object.entries(ds).map(([d, n]) => `${d} ${n}`).join(" · ")}`);
  return out.join("\n");
}

/** Comparación de dos corridas (antes y después de pasar una variante a ROOT): una variante no debería hacer fallar ninguna tarea que antes cumplía. */
export function compareLive(before: LiveRun, after: LiveRun): string {
  const a = new Map(before.results.map((r) => [r.id, r]));
  const rows = after.results.filter((r) => a.has(r.id)).map((r) => ({ id: r.id, was: a.get(r.id)!, now: r }));
  const broke = rows.filter((x) => x.was.pass && !x.now.pass);
  const fixed = rows.filter((x) => !x.was.pass && x.now.pass);
  const sum = (rs: readonly LiveResult[], k: "ms" | "calls" | "rejected" | "questions") => rs.reduce((t, r) => t + r[k], 0);
  const was = rows.map((x) => x.was);
  const now = rows.map((x) => x.now);
  const out = [
    `# Corrida real · ${before.label} → ${after.label}`,
    "",
    `Cumplen: ${was.filter((r) => r.pass).length} → ${now.filter((r) => r.pass).length} de ${rows.length} · se rompieron ${broke.length} · se arreglaron ${fixed.length}`,
    `Tiempo ${secs(sum(was, "ms"))} → ${secs(sum(now, "ms"))} · llamadas ${sum(was, "calls")} → ${sum(now, "calls")} · rechazadas ${sum(was, "rejected")} → ${sum(now, "rejected")} · preguntas ${sum(was, "questions")} → ${sum(now, "questions")}`,
    "",
    broke.length === 0 ? "**Ninguna tarea que cumplía dejó de cumplir.**" : `**Se rompieron: ${broke.map((x) => x.id).join(", ")}.** No pasar la variante sin entender por qué.`,
    "",
    "| Tarea | Antes | Después | Llamadas | Rechazadas | Tiempo |",
    "|---|---|---|---|---|---|",
    ...rows.map((x) => `| ${x.id} | ${x.was.pass ? "✔" : "✖"} | ${x.now.pass ? "✔" : "✖"} | ${x.was.calls} → ${x.now.calls} | ${x.was.rejected} → ${x.now.rejected} | ${secs(x.was.ms)} → ${secs(x.now.ms)} |`),
  ];
  return out.join("\n");
}
