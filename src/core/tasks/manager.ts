/**
 * JARVIS Core — Fachada de tareas.
 *
 * Es la única puerta entre el exterior (servidor HTTP, UI) y el motor: crea el contexto de cada tarea, lanza `runTask` en
 * segundo plano, expone las respuestas del usuario (lista de pendientes, mutación, pregunta) y la cancelación, y emite los eventos que el
 * servidor reenvía por SSE. No decide nada del flujo: eso es de `runTask`; aquí solo se conecta.
 *
 * - Una tarea = un `TaskContext` + un `TaskRuntime` + un `TaskTraceRecorder`. La traza se conecta por `EngineDeps.sink` y por
 *   `change`; la fachada no la conoce más que para cerrarla.
 * - Eventos: `created`, `change` (las operaciones normalizadas de un `apply`, con su versión `n`) y `waiting` (cambia lo que
 *   espera la tarea del usuario). El estado completo se pide con `get` (`ctx.snapshot()` + `n` + espera).
 * - Un error de programación dentro de `runTask` no deja la tarea colgada (`closing.ts`).
 * - Dónde viven las tareas, su retención y su recuperación desde disco: `store.ts`.
 */

import { previewUndo, undoEntries } from "../journal/undo.ts";
import type { UndoPreviewItem, UndoResult } from "../journal/undo.ts";
import { serverOfTool } from "../tools/manifest.ts";
import { BUDGET } from "../budget.ts";
import { create } from "../ctx/index.ts";
import type { ContextLimits, ContextOptions, TaskContext, TaskMode } from "../ctx/index.ts";
import type { EngineDeps, EngineLLM, IActionDecision, IProviderRegistry, PreviousTask } from "../contracts.ts";
import type { RecalledInput } from "../ctx/index.ts";
import type { ConfigSource } from "../config/schema.ts";
import { editedList } from "../engine/task/listReview.ts";
import { writeNoteFact } from "../engine/task/mailbox.ts";
import { runTask } from "../engine/task/runTask.ts";
import { TaskRuntime } from "../engine/shared/runtime.ts";
import { createEngineServices } from "../engine/shared/services.ts";
import type { EngineServices } from "../engine/shared/services.ts";
import { openTaskLog, tasksDirFromSource } from "../taskLog.ts";
import { argsMax } from "../tools/manifest.ts";
import { TaskTraceRecorder } from "../trace/recorder.ts";
import { errorMessage, newId } from "../utils.ts";
import { closeOnDefect } from "./closing.ts";
import { closedDto, summaryOf, toDto } from "./project.ts";
import { TaskStore } from "./store.ts";
import type { ControlResult, TaskDto, TaskEntry, TaskEvent, TaskSummary } from "./types.ts";

/** Motores que recibe la fachada; los construye la raíz de composición (server.ts). */
interface TaskManagerDeps {
  readonly decision: IActionDecision;
  readonly registry: IProviderRegistry;
  readonly llm: EngineLLM;
}

type TaskListener = (event: TaskEvent) => void;

/** El hilo con el que empieza una tarea: lo arma la sesión (`core/session/`) con su última tarea y su registro de entidades. */
export interface TaskThread {
  readonly previousTask: PreviousTask | null;
  readonly previousTaskId: string | null;
  readonly sessionEntities: { readonly previous: readonly RecalledInput[]; readonly matched: readonly RecalledInput[] };
  /** Seguir una tarea cortada por un reinicio: el plan empieza con estos ítems, sin D0 ni lista nueva. */
  readonly seedItems?: readonly string[];
}

export class TaskManager {
  private readonly store: TaskStore;
  private readonly listeners = new Set<TaskListener>();
  /** Ejecuciones en curso (con la escritura de su traza). */
  private readonly inFlight = new Set<Promise<void>>();
  /** Quienes esperan el cierre de cada tarea (la sesión: entidades, cola). Se llaman con el contexto ya cerrado y su respuesta escrita. */
  private readonly finishedListeners = new Set<(ctx: TaskContext) => void>();
  private readonly tasksDir: string;
  private readonly contextLimits: ContextLimits = {
    summaryMax: BUDGET.summaryMax,
    argsStringMax: argsMax(BUDGET.argsStringDefault),
    factValueMax: BUDGET.factValueMax,
    jsonMaxDepth: BUDGET.jsonMaxDepth,
    recalledKeyMax: BUDGET.recalledKeyMax,
    recalledValueMax: BUDGET.recalledValueMax,
    threadValueMax: BUDGET.threadValueMax,
  };
  private readonly onListenerError = (error: unknown): void => {
    console.error("[Tasks] un suscriptor de `change` falló:", errorMessage(error));
  };

  constructor(
    private readonly deps: TaskManagerDeps,
    private readonly getConfig: ConfigSource,
    private readonly services: EngineServices = createEngineServices(getConfig),
  ) {
    this.tasksDir = tasksDirFromSource(this.getConfig);
    this.store = new TaskStore(this.tasksDir, this.onListenerError);
  }

  addEventListener(listener: TaskListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Tareas que estaban no terminales al arrancar el servidor y se cerraron con motivo `restart`. */
  interruptedOnStartup(): readonly TaskSummary[] {
    return this.store.interruptedOnStartup();
  }

  // ─────────── Ciclo de vida ───────────

  /** Tareas sin cerrar (en curso o esperando al usuario). */
  activeCount(): number {
    return this.store.activeCount();
  }

  /** Avisa el cierre de cada tarea (después de su respuesta final). Devuelve cómo dejar de escuchar. */
  onFinished(listener: (ctx: TaskContext) => void): () => void {
    this.finishedListeners.add(listener);
    return () => void this.finishedListeners.delete(listener);
  }

  /** Crea la tarea y la lanza en segundo plano. Devuelve su estado inicial. `thread`: el hilo que le pasa la sesión; sin él, la tarea empieza sin historia. */
  start(message: string, mode: TaskMode, thread: TaskThread | null = null): TaskDto {
    const id = newId("task");
    const startedAt = Date.now();
    let created = false;
    const log = openTaskLog(this.tasksDir, {
      id,
      mode,
      request: message,
      startedAt,
      limits: this.contextLimits,
    });
    const options: ContextOptions = {
      ...this.contextLimits,
      now: () => {
        if (!created) {
          created = true;
          return startedAt;
        }
        return Date.now();
      },
      onApply: log.onApply,
      onListenerError: this.onListenerError,
    };
    const ctx = create.context({ id, request: message, mode }, options);
    const recorder = new TaskTraceRecorder(ctx, this.getConfig);
    const runtime = new TaskRuntime({
      onChange: (waiting) => {
        recorder.onWaiting(waiting);
        this.store.setSummary(id, summaryOf(ctx, waiting));
        this.emit({ type: "waiting", taskId: id, waiting });
      },
      onPause: (paused) => {
        recorder.onPaused(paused);
        this.emit({ type: "paused", taskId: id, paused });
      },
    });
    const entry: TaskEntry = { ctx, runtime, recorder };

    const summary = summaryOf(ctx, runtime.waiting);
    ctx.on("change", (event) => {
      this.store.setSummary(id, summaryOf(ctx, runtime.waiting));
      this.emit({ type: "change", taskId: id, n: event.n, at: event.at, ops: event.ops });
    });
    this.store.add(entry, summary);
    this.emit({ type: "created", taskId: id, n: ctx.n, summary });

    const deps: EngineDeps = {
      ...this.deps,
      ...this.services,
      sink: recorder.sink,
      previousTask: thread?.previousTask ?? null,
      previousTaskId: thread?.previousTaskId ?? null,
      ...(thread === null ? {} : { sessionEntities: thread.sessionEntities }),
      ...(thread?.seedItems === undefined ? {} : { seedItems: thread.seedItems }),
    };
    // La ejecución incluye la escritura de la traza (asíncrona, después de la respuesta): `drain` espera a ambas al apagar el servidor.
    const run: Promise<void> = runTask(ctx, runtime, deps)
      .catch((error: unknown) => this.closeOnDefect(entry, error))
      .then(() => this.notifyFinished(ctx))
      .finally(() => recorder.finish())
      .finally(() => void this.inFlight.delete(run));
    this.inFlight.add(run);

    return toDto(entry);
  }

  private notifyFinished(ctx: TaskContext): void {
    for (const listener of [...this.finishedListeners]) {
      try {
        listener(ctx);
      } catch (error) {
        console.error("[Tasks] un suscriptor del cierre falló:", errorMessage(error));
      }
    }
  }

  /** El contexto de una tarea retenida en memoria (la sesión lo lee para el estado y las entidades). */
  contextOf(taskId: string): TaskContext | null {
    return this.store.contextOf(taskId) ?? null;
  }

  /** Lo que espera la tarea del usuario, o `null`. */
  waitingOf(taskId: string): TaskEntry["runtime"]["waiting"] {
    return this.store.entry(taskId)?.runtime.waiting ?? null;
  }

  /**
   * Buzón (doc de rediseño 05 §4): una nota del usuario para la tarea en curso. Se aplica en el próximo límite de ítem; si la tarea ya tiene un paso, queda además como hecho
   * `note_<n>`, así el próximo intento del paso en curso la ve.
   */
  note(taskId: string, text: string): ControlResult {
    const entry = this.store.entry(taskId);
    if (!entry) return "unknown_task";
    if (entry.ctx.isClosed() || entry.runtime.cancelled) return "not_waiting";
    const value = text.trim();
    if (value === "") return "invalid_input";
    const step = entry.ctx.find("steps", {}).at(-1);
    entry.runtime.pushNote(value, step !== undefined);
    if (step !== undefined) writeNoteFact(entry.ctx, value, step.id);
    return "ok";
  }

  /** Cancela la tarea: aborta lo que esté en curso y resuelve la espera. El cierre (`user_cancelled`) lo escribe `runTask`. */
  cancel(taskId: string): ControlResult {
    const entry = this.store.entry(taskId);
    if (!entry) return "unknown_task";
    if (entry.ctx.isClosed()) return "not_waiting";
    entry.runtime.cancel();
    return "ok";
  }

  /**
   * Espera a que terminen las ejecuciones en curso (cierre de la tarea, cierre de sus procesos en segundo plano y escritura de la traza),
   * hasta `timeoutMs`. Se usa después de `cancelAll`, antes de apagar los servidores MCP.
   */
  async drain(timeoutMs: number): Promise<void> {
    if (this.inFlight.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([Promise.allSettled([...this.inFlight]), limit]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** Cancela todas las tareas abiertas (cierre del servidor). */
  cancelAll(): void {
    for (const entry of this.store.values()) if (!entry.ctx.isClosed()) entry.runtime.cancel();
  }

  // ─────────── Lectura ───────────

  get(taskId: string): TaskDto | null {
    const entry = this.store.entry(taskId);
    if (entry) return toDto(entry);
    const ctx = this.store.loadFromDisk(taskId);
    return ctx ? closedDto(ctx) : null;
  }

  /** Lo que se puede deshacer (de una tarea, o las entradas elegidas), de lo más nuevo a lo más viejo, con los conflictos a la vista (doc 07 §7.2). */
  undoPreview(filter: { readonly taskId?: string; readonly ids?: readonly string[] }): UndoPreviewItem[] {
    const journal = this.services.journal;
    return journal === undefined ? [] : previewUndo(journal, filter);
  }

  /** Deshace lo elegido. Es la única confirmación del lote: quien llama ya le mostró al usuario `undoPreview`. `force` restaura también lo que cambió después. */
  async undo(filter: { readonly taskId?: string; readonly ids?: readonly string[] }, force = false): Promise<UndoResult[]> {
    const journal = this.services.journal;
    if (journal === undefined) return [];
    const callTool = async (tool: string, args: Readonly<Record<string, unknown>>) => {
      const server = serverOfTool(tool);
      const provider = server === undefined ? undefined : this.deps.registry.getProvider(server);
      if (provider === undefined) throw new Error(`la herramienta '${tool}' no está disponible`);
      return provider.callTool(tool, { ...args });
    };
    const results = await undoEntries(journal, filter, { callTool }, { force });
    for (const r of results) console.log(`[Undo] ${r.id}: ${r.outcome} — ${r.detail}`);
    return results;
  }

  /** Texto completo de una ref de la tarea. La ruta sale del contexto, nunca del pedido, y el almacén solo lee dentro de su carpeta. */
  async readRef(taskId: string, refId: string): Promise<{ readonly text: string } | "unknown_task" | "unknown_ref" | "unavailable"> {
    const ctx = this.store.contextOf(taskId);
    if (!ctx) return "unknown_task";
    const ref = ctx.snapshot().refs.find((r) => r.id === refId);
    if (!ref) return "unknown_ref";
    try {
      return { text: await this.services.vault.readAll(ref.where) };
    } catch (error) {
      console.warn(`[Tasks] no se pudo leer la ref ${refId}: ${errorMessage(error)}`);
      return "unavailable";
    }
  }

  /** Ids de las tareas retenidas en memoria (la retención en disco no borra sus refs ni su log). */
  taskIds(): string[] {
    return this.store.ids();
  }

  list(): TaskSummary[] {
    return this.store.list();
  }

  // ─────────── Respuestas del usuario ───────────

  /**
   * Aprueba la lista de pendientes que espera revisión. `waitId` (opcional) debe ser el de la espera actual. Con `items` es la lista que dejó el usuario
   * (se limpia con `editedList`; si no queda ningún ítem, `invalid_input`).
   */
  approveList(taskId: string, waitId?: string, items?: readonly string[]): ControlResult {
    const edited = items === undefined ? undefined : editedList(items);
    if (edited !== undefined && edited.length === 0) return "invalid_input";
    return this.control(taskId, "list", waitId, (runtime, id) => runtime.resolveListReview(id, edited === undefined ? { approved: true } : { approved: true, items: edited }));
  }

  /** Pide al modelo que rehaga la lista con la instrucción del usuario. */
  modifyList(taskId: string, feedback: string, waitId?: string): ControlResult {
    return this.control(taskId, "list", waitId, (runtime, id) => runtime.resolveListReview(id, { approved: false, instruction: feedback }));
  }

  /** Rechaza la lista sin instrucción: la tarea se cancela. */
  rejectList(taskId: string, waitId?: string): ControlResult {
    return this.control(taskId, "list", waitId, (runtime, id) => runtime.resolveListReview(id, { approved: false }));
  }

  /** Acepta la mutación que espera confirmación; con `remember`, también las idénticas (misma herramienta y mismo comando o ruta) durante esta tarea. */
  approveCall(taskId: string, waitId?: string, remember = false): ControlResult {
    return this.control(taskId, "approval", waitId, (runtime, id) => runtime.resolveApproval(id, true, undefined, remember));
  }

  /** Rechaza la mutación, con una instrucción opcional que el motor deja a la vista del modelo. */
  denyCall(taskId: string, instruction?: string, waitId?: string): ControlResult {
    return this.control(taskId, "approval", waitId, (runtime, id) => runtime.resolveApproval(id, false, instruction));
  }

  /** Responde la pregunta abierta. `waitId` (opcional) debe coincidir con `question.id` si se envía. Una respuesta vacía no se aplica (`not_waiting`). */
  answer(taskId: string, text: string, waitId?: string): ControlResult {
    const entry = this.store.entry(taskId);
    if (!entry) return "unknown_task";
    const waiting = entry.runtime.waiting;
    if (waiting === null || waiting.kind !== "question") return "not_waiting";
    if (waitId !== undefined && waitId !== waiting.question.id) return "not_waiting";
    return entry.runtime.answer(text, waiting.question.id) ? "ok" : "not_waiting";
  }

  // ─────────── Internos ───────────

  private control(
    taskId: string,
    kind: "list" | "approval",
    waitId: string | undefined,
    resolve: (runtime: TaskRuntime, id: string) => boolean,
  ): ControlResult {
    const entry = this.store.entry(taskId);
    if (!entry) return "unknown_task";
    const waiting = entry.runtime.waiting;
    if (waiting === null || waiting.kind !== kind) return "not_waiting";
    if (waitId !== undefined && waitId !== waiting.request.id) return "not_waiting";
    return resolve(entry.runtime, waiting.request.id) ? "ok" : "not_waiting";
  }

  private emit(event: TaskEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("[Tasks] un suscriptor de eventos falló:", errorMessage(error));
      }
    }
  }

  /** Defecto de programación en `runTask`: la tarea no puede quedar abierta. Se cancela lo que corra y se cierra con `unrecoverable` y respaldo. */
  private closeOnDefect({ ctx, runtime }: TaskEntry, error: unknown): void {
    console.error("[Tasks] error interno en la ejecución de la tarea:", error);
    runtime.cancel();
    closeOnDefect(ctx);
  }
}
