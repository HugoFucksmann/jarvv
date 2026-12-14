/**
 * Proveedor nativo `jarvis_agents`: la tool `claude_code` (doc de rediseño 03, tipo A). Delega un ítem entero al comando `claude` en modo no interactivo.
 *
 * - **Lanzar** (`{ goal, request, findings, entities, workdir, permission, network, maxMinutes, model? }`, armado por código en `engine/call/delegate.ts`): valida la
 *   carpeta (existe, dentro de `allowedDirectories`, fuera de las protegidas), toma un checkpoint de la carpeta (nombre, tamaño y fecha de cada archivo) y lanza
 *   `claude -p --output-format json` con el encargo por la entrada estándar. El sobre se traduce a banderas: `permission` → `--allowedTools` (read: leer y buscar; edit:
 *   además editar, con `--permission-mode acceptEdits`; full: además `Bash`), `network = false` → `--disallowedTools WebFetch,WebSearch`, `model` → `--model`.
 *   El proceso no hereda los secretos de Jarvis (`envRemove`).
 * - **Seguir** (`{ pid }`): espera más. `{ pid, input }` responde lo que el agente preguntó, con `--resume <sesión>`. El `pid` es el número del encargo, no un proceso
 *   del sistema (impares: no chocan con los de Windows, múltiplos de 4).
 * - Cada llamada espera hasta el plazo de la herramienta y vuelve con el primer estado: `running` (sigue trabajando), `waiting_input` (pregunta; el motor se la hace al
 *   usuario), `done` (con lo que cambió en la carpeta contra el checkpoint y el informe) o un error (`failed`, plazo `maxMinutes` vencido: se corta el proceso).
 * - El agente cierra su respuesta con una línea JSON `{"status": "done" | "needs_user" | "failed", "summary", "question"}` que pide la plantilla del encargo.
 * - Al terminar una tarea (`onTaskEnd`), cualquiera sea el resultado, se cortan sus encargos: un agente no es un servicio que deba quedar vivo. `close` corta todos.
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { checkAllowedDirectory, canonicalPath, isPathInsideCanonical } from "../../core/policy/allowedDirs.ts";
import type { TaskEndOutcome, ToolCallOptions, ToolProvider } from "../../core/tools/provider.ts";
import { cancelledResult, toolFail, toolResult } from "../../core/tools/result.ts";
import type { ProviderCallResult, ProviderTool } from "../../core/types/provider.ts";
import { errorMessage } from "../../core/utils.ts";
import { killTree } from "../../core/tools/processTree.ts";

const SERVER = "jarvis_agents";
const CLAUDE_CODE = "claude_code";

/** Lo que la llamada se guarda del plazo de la herramienta para volver a tiempo con `status: running`. */
const RETURN_MARGIN_MS = 5_000;
const MIN_WAIT_MS = 1_000;
/** Archivos que mira el checkpoint como máximo (una carpeta enorme no se recorre entera). */
const MAX_SNAPSHOT_FILES = 20_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", "dist", "build", ".next"]);
const MAX_LISTED_CHANGES = 20;
const MAX_REPORT_CHARS = 3_000;
const MAX_INPUT_CHARS = 2_000;
const VERSION_TIMEOUT_MS = 15_000;
/**
 * Variables de una sesión de Claude Code que lanzó a Jarvis (o a quien lo arrancó): marcan al hijo como sesión hija de otra y apuntan a su proxy, sin su autenticación
 * («Not logged in»). El agente arranca como una sesión propia, con las credenciales de su usuario. `ANTHROPIC_API_KEY` se conserva: es la credencial del agente.
 */
const HOST_SESSION_ENV = /^(?:CLAUDECODE|CLAUDE_CODE_\w+|CLAUDE_AGENT_SDK_\w+|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_PREVIEW_\w+|ANTHROPIC_BASE_URL)$/;

export type AgentPermission = "read" | "edit" | "full";

const READ_TOOLS = ["Read", "Glob", "Grep", "LS"];
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const NET_TOOLS = ["WebFetch", "WebSearch"];

/** Las banderas del sobre de capacidad (sin el encargo, que va por la entrada estándar). */
export function envelopeFlags(permission: AgentPermission, network: boolean, model: string): string[] {
  const allowed = [...READ_TOOLS, ...(permission === "read" ? [] : EDIT_TOOLS), ...(permission === "full" ? ["Bash"] : []), ...(network ? NET_TOOLS : [])];
  return [
    "--allowedTools",
    allowed.join(","),
    ...(network ? [] : ["--disallowedTools", NET_TOOLS.join(",")]),
    ...(permission === "read" ? [] : ["--permission-mode", "acceptEdits"]),
    ...(model.trim() === "" ? [] : ["--model", model.trim()]),
  ];
}

/** El encargo (plantilla fija, en inglés: lo lee el agente). */
export function briefOf(args: Readonly<Record<string, unknown>>): string {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const findings = Array.isArray(args.findings)
    ? args.findings.flatMap((f) => (f !== null && typeof f === "object" && typeof (f as { goal?: unknown }).goal === "string" ? [`- ${(f as { goal: string }).goal} => ${String((f as { finding?: unknown }).finding ?? "")}`] : []))
    : [];
  const entities = Array.isArray(args.entities)
    ? args.entities.flatMap((e) => (e !== null && typeof e === "object" && typeof (e as { value?: unknown }).value === "string" ? [`- ${(e as { value: string }).value}`] : []))
    : list(args.entities).map((e) => `- ${e}`);
  return [
    "You are working for Jarvis, a local assistant, on one delegated task. Work only inside the current directory.",
    "",
    `GOAL: ${String(args.goal ?? "")}`,
    `USER REQUEST (literal): ${String(args.request ?? "")}`,
    ...(list(args.notes).length > 0 ? ["", "USER NOTES (follow them):", ...list(args.notes).map((n) => `- ${n}`)] : []),
    ...(findings.length > 0 ? ["", "ALREADY FOUND:", ...findings] : []),
    ...(entities.length > 0 ? ["", "PATHS AND URLS MENTIONED:", ...entities] : []),
    "",
    "When you finish, end your reply with ONE line of JSON and nothing after it:",
    '{"status": "done" | "needs_user" | "failed", "summary": "<what you did or found, in the language of the user request>", "question": "<only with needs_user>"}',
    'Use "needs_user" only if you cannot continue without an answer from the user.',
  ].join("\n");
}

export interface AgentReport {
  readonly status: "done" | "needs_user" | "failed";
  readonly summary: string;
  readonly question: string | null;
  readonly sessionId: string | null;
}

/** Lo que devolvió `claude -p --output-format json`: el JSON de resultado y, dentro de su texto, la última línea JSON del encargo. Sin ella, el texto es el informe. */
export function parseAgentOutput(stdout: string): AgentReport {
  let outer: Record<string, unknown> | null = null;
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    try {
      const v = JSON.parse(line) as unknown;
      if (v !== null && typeof v === "object" && !Array.isArray(v)) {
        outer = v as Record<string, unknown>;
        break;
      }
    } catch {
      // una línea que no es JSON: se sigue buscando
    }
  }
  const text = typeof outer?.result === "string" ? outer.result : stdout;
  const sessionId = typeof outer?.session_id === "string" ? outer.session_id : null;
  const failedOuter = outer?.is_error === true;
  const tail = [...text.matchAll(/\{[^{}]*"status"\s*:\s*"(?:done|needs_user|failed)"[^{}]*\}/g)].at(-1);
  if (tail !== undefined) {
    try {
      const j = JSON.parse(tail[0]) as { status: AgentReport["status"]; summary?: unknown; question?: unknown };
      const rest = text.slice(0, tail.index).trim();
      const summary = typeof j.summary === "string" && j.summary.trim() !== "" ? j.summary.trim() : rest;
      const question = typeof j.question === "string" && j.question.trim() !== "" ? j.question.trim() : null;
      const status = j.status === "needs_user" && question === null ? "done" : j.status;
      return { status: failedOuter ? "failed" : status, summary, question, sessionId };
    } catch {
      // JSON roto: cae al texto entero
    }
  }
  return { status: failedOuter || text.trim() === "" ? "failed" : "done", summary: text.trim(), question: null, sessionId };
}

type Snapshot = Map<string, string>;

/** Nombre → `tamaño:fecha` de los archivos de la carpeta (sin `.git`, `node_modules`…), hasta `MAX_SNAPSHOT_FILES`. */
export function snapshotDir(root: string): Snapshot {
  const out: Snapshot = new Map();
  const walk = (dir: string): void => {
    if (out.size >= MAX_SNAPSHOT_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.size >= MAX_SNAPSHOT_FILES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full);
      } else if (e.isFile()) {
        try {
          const st = fs.statSync(full);
          out.set(path.relative(root, full), `${st.size}:${st.mtimeMs}`);
        } catch {
          // desapareció entre la lista y el stat
        }
      }
    }
  };
  walk(root);
  return out;
}

export interface DirChanges {
  readonly added: string[];
  readonly modified: string[];
  readonly deleted: string[];
}

export function diffSnapshots(before: Snapshot, after: Snapshot): DirChanges {
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const [k, v] of after) {
    const old = before.get(k);
    if (old === undefined) added.push(k);
    else if (old !== v) modified.push(k);
  }
  for (const k of before.keys()) if (!after.has(k)) deleted.push(k);
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

interface Run {
  readonly child: ChildProcess;
  readonly done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

interface Job {
  readonly id: number;
  readonly taskId: string;
  readonly workdir: string;
  readonly flags: string[];
  readonly checkpoint: Snapshot;
  readonly startedAt: number;
  readonly deadline: number;
  run: Run | null;
  sessionId: string | null;
  question: string | null;
  killTimer: NodeJS.Timeout | null;
  timedOut: boolean;
}

export interface ClaudeCodeOptions {
  /** ¿Está habilitada la delegación? Se lee en cada `listTools` (configuración `claudeCodeEnabled`). */
  readonly enabled: () => boolean;
  /** El comando (`claude`); las pruebas pasan uno falso con `commandArgs` delante. */
  readonly command?: string;
  readonly commandArgs?: readonly string[];
  readonly envRemove?: readonly string[];
  readonly allowedDirectories?: () => readonly string[];
  /** Carpetas donde nunca se delega (el proyecto de Jarvis, sus datos). */
  readonly protectedDirs?: () => readonly string[];
}

const TOOL: ProviderTool = {
  name: CLAUDE_CODE,
  inputSchema: {
    type: "object",
    properties: {
      goal: { type: "string" },
      request: { type: "string" },
      notes: { type: "array" },
      findings: { type: "array" },
      entities: { type: "array" },
      workdir: { type: "string" },
      permission: { type: "string", enum: ["read", "edit", "full"] },
      network: { type: "boolean" },
      maxMinutes: { type: "integer" },
      model: { type: "string" },
      pid: { type: "integer" },
      input: { type: "string" },
    },
    additionalProperties: false,
  },
};

const seconds = (ms: number): string => `${Math.round(ms / 1000)}s`;

/** Un argumento para `cmd.exe` (los `.cmd` de npm en Windows se lanzan con shell). */
const quoteArg = (a: string): string => (/^[\w.,:/\\=@-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`);

/**
 * Cómo lanzar el comando. En Windows, un nombre sin extensión se busca como `.exe` en el PATH (el instalador nativo de Claude Code deja `claude.exe`) y se lanza sin
 * shell; si no hay `.exe` (el `.cmd` de npm), con shell y los argumentos entre comillas. Los argumentos son banderas fijas: el encargo va por la entrada estándar.
 */
export function launchSpec(command: string, args: readonly string[], platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; shell: boolean } {
  if (platform !== "win32" || /\.exe$/i.test(command)) return { file: command, args: [...args], shell: false };
  if (!/[\\/]/.test(command) && path.extname(command) === "") {
    for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
      if (dir.trim() === "") continue;
      const exe = path.join(dir.trim(), `${command}.exe`);
      if (fs.existsSync(exe)) return { file: exe, args: [...args], shell: false };
    }
  }
  return { file: quoteArg(command), args: args.map(quoteArg), shell: true };
}

export class ClaudeCodeProvider implements ToolProvider {
  readonly name = SERVER;
  readonly version = "1.0.0";
  private readonly jobs = new Map<number, Job>();
  private nextId = 4_001;
  private available: Promise<boolean> | null = null;

  constructor(private readonly options: ClaudeCodeOptions) {}

  async listTools(): Promise<ProviderTool[]> {
    if (!this.options.enabled()) return [];
    return (await this.isAvailable()) ? [TOOL] : [];
  }

  isConnected(): boolean {
    return true;
  }

  async reconnect(): Promise<void> {
    this.available = null;
  }

  async close(): Promise<void> {
    await Promise.all([...this.jobs.values()].map((j) => this.dispose(j)));
  }

  async onTaskEnd(taskId: string, _outcome: TaskEndOutcome): Promise<void> {
    await Promise.all([...this.jobs.values()].filter((j) => j.taskId === taskId).map((j) => this.dispose(j)));
  }

  async callTool(name: string, args: Record<string, unknown>, options: ToolCallOptions = {}): Promise<ProviderCallResult> {
    if (name !== CLAUDE_CODE) return toolFail(`Unknown tool '${name}'.`);
    const taskId = options.taskId ?? "";
    const waitMs = Math.max((options.timeoutMs ?? 120_000) - RETURN_MARGIN_MS, MIN_WAIT_MS);
    if (typeof args.pid === "number") return this.resume(args.pid, args.input, taskId, waitMs, options.signal);
    return this.launch(args, taskId, waitMs, options.signal);
  }

  // ───────────────────────── Lanzar y seguir ─────────────────────────

  private async launch(args: Record<string, unknown>, taskId: string, waitMs: number, signal: AbortSignal | undefined): Promise<ProviderCallResult> {
    const workdir = typeof args.workdir === "string" ? args.workdir.trim() : "";
    if (workdir === "") return toolFail("No working folder: the request names no existing folder and claudeCodeWorkdir is empty. Ask the user which project folder to use.");
    let isDir = false;
    try {
      isDir = fs.statSync(workdir).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) return toolFail(`The working folder '${workdir}' does not exist.`);
    const allowed = checkAllowedDirectory(workdir, this.options.allowedDirectories?.() ?? []);
    if (!allowed.allowed) return toolFail(`The working folder '${workdir}' is outside the allowed directories.`);
    const canon = canonicalPath(workdir);
    const protectedHit = (this.options.protectedDirs?.() ?? []).find((d) => isPathInsideCanonical(canonicalPath(d), canon) || isPathInsideCanonical(canon, canonicalPath(d)));
    if (protectedHit !== undefined) return toolFail(`The working folder '${workdir}' overlaps a protected folder of Jarvis; delegation is not allowed there.`);

    const permission: AgentPermission = args.permission === "read" || args.permission === "full" ? args.permission : "edit";
    const network = args.network === true;
    const minutes = typeof args.maxMinutes === "number" && args.maxMinutes > 0 ? Math.min(args.maxMinutes, 120) : 20;
    const model = typeof args.model === "string" ? args.model : "";
    const now = Date.now();
    const job: Job = {
      id: this.nextId,
      taskId,
      workdir,
      flags: envelopeFlags(permission, network, model),
      checkpoint: snapshotDir(workdir),
      startedAt: now,
      deadline: now + minutes * 60_000,
      run: null,
      sessionId: null,
      question: null,
      killTimer: null,
      timedOut: false,
    };
    this.nextId += 2;
    this.jobs.set(job.id, job);
    job.killTimer = setTimeout(() => {
      job.timedOut = true;
      void this.killRun(job);
    }, minutes * 60_000);
    job.killTimer.unref?.();
    try {
      job.run = this.spawnRun(job, [], briefOf(args));
    } catch (error) {
      await this.dispose(job);
      return toolFail(`Could not start Claude Code: ${errorMessage(error)}`);
    }
    return this.settle(job, waitMs, signal);
  }

  private async resume(pid: number, input: unknown, taskId: string, waitMs: number, signal: AbortSignal | undefined): Promise<ProviderCallResult> {
    const job = this.jobs.get(pid);
    if (job === undefined || job.taskId !== taskId) return toolFail(`There is no delegated job ${pid} in this task. Start a new one.`);
    if (typeof input === "string" && input.trim() !== "") {
      if (job.run !== null || job.question === null || job.sessionId === null) return this.settle(job, waitMs, signal, "The input was ignored: the agent was not waiting for an answer.");
      job.question = null;
      try {
        job.run = this.spawnRun(job, ["--resume", job.sessionId], input.slice(0, MAX_INPUT_CHARS));
      } catch (error) {
        await this.dispose(job);
        return toolFail(`Could not resume Claude Code: ${errorMessage(error)}`);
      }
    }
    return this.settle(job, waitMs, signal);
  }

  private spawnRun(job: Job, extra: readonly string[], stdin: string): Run {
    const command = this.options.command ?? "claude";
    const args = [...(this.options.commandArgs ?? []), "-p", "--output-format", "json", ...extra, ...job.flags];
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of this.options.envRemove ?? []) delete env[k];
    for (const k of Object.keys(env)) if (HOST_SESSION_ENV.test(k)) delete env[k];
    const spec = launchSpec(command, args);
    const child = spawn(spec.file, spec.args, { cwd: job.workdir, env, shell: spec.shell, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      stdout += d;
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      stderr += d.slice(0, 4_000);
    });
    const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      child.on("error", (e) => resolve({ code: -1, stdout, stderr: `${stderr}\n${errorMessage(e)}` }));
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(stdin);
    return { child, done };
  }

  // ───────────────────────── Esperar y responder ─────────────────────────

  private async settle(job: Job, waitMs: number, signal: AbortSignal | undefined, note?: string): Promise<ProviderCallResult> {
    const header = (state: string, extra: string[] = []): string => [`status: ${state}`, `pid: ${job.id}`, `elapsed: ${seconds(Date.now() - job.startedAt)}`, ...extra].join(" · ");
    if (job.run === null) {
      if (job.question !== null) return this.waitingResult(job, header);
      return toolFail(`The delegated job ${job.id} is no longer active.`);
    }
    const run = job.run;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const outcome = await Promise.race([
      run.done.then((r) => ({ kind: "finished" as const, r })),
      new Promise<{ kind: "running" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "running" }), waitMs);
      }),
      new Promise<{ kind: "cancelled" }>((resolve) => {
        if (signal === undefined) return;
        if (signal.aborted) return resolve({ kind: "cancelled" });
        onAbort = () => resolve({ kind: "cancelled" });
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);

    if (outcome.kind === "cancelled") {
      await this.dispose(job);
      return cancelledResult();
    }
    if (outcome.kind === "running") {
      const text = [header("running"), ...(note ? [note] : []), "The agent is still working. Its result comes with the next call."].join("\n");
      return toolResult({ text, raw: "", data: { state: "running", pid: job.id, truncated: false } });
    }
    job.run = null;
    const { code, stdout, stderr } = outcome.r;
    if (job.timedOut) {
      await this.dispose(job);
      return toolFail(`Claude Code exceeded its time limit and was stopped (pid ${job.id}). Files it changed so far stay as they are.`, { state: "failed", pid: job.id });
    }
    const report = parseAgentOutput(stdout);
    if (report.sessionId !== null) job.sessionId = report.sessionId;
    if (code !== 0 && report.summary === "") {
      await this.dispose(job);
      return toolFail(`Claude Code failed (exit code ${code}): ${(stderr.trim() || "no output").slice(0, 500)}`, { state: "failed", pid: job.id });
    }
    if (report.status === "needs_user" && report.question !== null && job.sessionId !== null) {
      job.question = report.question;
      return this.waitingResult(job, header);
    }
    const changes = diffSnapshots(job.checkpoint, snapshotDir(job.workdir));
    await this.dispose(job);
    const changed = changes.added.length + changes.modified.length + changes.deleted.length;
    const lines = [
      ...changes.added.slice(0, MAX_LISTED_CHANGES).map((f) => `+ ${f}`),
      ...changes.modified.slice(0, MAX_LISTED_CHANGES).map((f) => `~ ${f}`),
      ...changes.deleted.slice(0, MAX_LISTED_CHANGES).map((f) => `- ${f}`),
    ];
    const summary = report.summary.slice(0, MAX_REPORT_CHARS);
    if (report.status === "failed") {
      return toolFail([`Claude Code could not do it (pid ${job.id}, ${changed} file(s) changed).`, ...lines, summary].join("\n"), { state: "failed", pid: job.id });
    }
    const text = [header("done", [`workdir: ${job.workdir}`, `changed: ${changed} file(s)`]), ...(lines.length > 0 ? ["Changed files:", ...lines] : []), "Report:", summary].join("\n");
    return toolResult({ text, raw: report.summary, data: { state: "finished", pid: job.id, changes, truncated: report.summary.length > MAX_REPORT_CHARS } });
  }

  private waitingResult(job: Job, header: (state: string) => string): ProviderCallResult {
    const prompt = job.question ?? "";
    const text = [header("waiting_input"), `The agent asks: "${prompt}". The user is asked for the answer; then the same job continues.`].join("\n");
    return toolResult({ text, raw: "", data: { state: "waiting_input", pid: job.id, prompt, truncated: false } });
  }

  // ───────────────────────── Cerrar ─────────────────────────

  private async killRun(job: Job): Promise<void> {
    const pid = job.run?.child.pid;
    if (pid !== undefined && job.run?.child.exitCode === null) await killTree(pid).catch(() => undefined);
  }

  private async dispose(job: Job): Promise<void> {
    if (job.killTimer !== null) clearTimeout(job.killTimer);
    job.killTimer = null;
    await this.killRun(job);
    this.jobs.delete(job.id);
  }

  private isAvailable(): Promise<boolean> {
    if (this.available === null) {
      this.available = new Promise<boolean>((resolve) => {
        const command = this.options.command ?? "claude";
        try {
          const spec = launchSpec(command, [...(this.options.commandArgs ?? []), "--version"]);
          const child = spawn(spec.file, spec.args, { shell: spec.shell, windowsHide: true, stdio: "ignore" });
          const timer = setTimeout(() => {
            child.kill();
            resolve(false);
          }, VERSION_TIMEOUT_MS);
          child.on("error", () => {
            clearTimeout(timer);
            resolve(false);
          });
          child.on("close", (code) => {
            clearTimeout(timer);
            resolve(code === 0);
          });
        } catch {
          resolve(false);
        }
      });
      // Si no está, se vuelve a probar en el próximo listado (el usuario pudo instalarlo).
      void this.available.then((ok) => {
        if (!ok) this.available = null;
      });
    }
    return this.available;
  }
}
