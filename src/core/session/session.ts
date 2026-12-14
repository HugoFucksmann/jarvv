/**
 * JARVIS Core — La sesión (doc de rediseño 05): una conversación por usuario, común a todos los canales, con una tarea a la vez.
 *
 * - **Entrada única** (`message`): todo mensaje pasa por el enrutador (`router.ts`). Sin tarea en curso lanza una; con una tarea, el mensaje es la respuesta a su pregunta, una
 *   nota para su buzón, una consulta de estado (contestada por código), charla (contestada por el generativo sin tocar la tarea) o un pedido nuevo (a la cola).
 * - **Duda**: el enrutador no adivina; la sesión pregunta «¿es para la tarea en curso o es algo nuevo?» y espera la elección (`resolveClarify`).
 * - **Cola**: un pedido nuevo con una tarea en curso se anota y se lanza al cerrarse la tarea, con el hilo de la que acaba de terminar.
 * - **Hilo y entidades**: cada tarea cerrada deja sus entidades (`entities.ts`) y pasa a ser la anterior de la próxima.
 * - **Reinicio**: si al arrancar la tarea activa quedó cortada (`restart`), la sesión ofrece seguir con lo que faltaba (`resolveOffer`).
 * - **Memoria** (doc 06): «acordate que…» propone un hecho; al cerrar una tarea se ofrece recordar un dato que hubo que preguntar o guardar la tarea como rutina; una
 *   corrección que afirma un dato también se ofrece. Nada se guarda sin la elección del usuario (`resolvePending`). Un mensaje que coincide con la frase de una rutina
 *   lanza la tarea con sus ítems. Cada tarea cerrada deja una línea en el historial (`core/history`).
 *
 * La sesión no decide nada del flujo de una tarea: lo hace el motor. Escribe su log (`log.ts`) y emite eventos para los clientes.
 */

import { BUDGET } from "../budget.ts";
import type { EngineLLM, IActionDecision } from "../contracts.ts";
import type { TaskContext, TaskMode } from "../ctx/index.ts";
import { create } from "../ctx/index.ts";
import { finalRenderOptions, finalViewOptions } from "../engine/shared/decisionInputs.ts";
import { previousTaskOf } from "../engine/task/thread.ts";
import { interactive } from "../models/lane.ts";
import { renderFinal } from "../render/index.ts";
import type { TaskManager, TaskThread } from "../tasks/manager.ts";
import type { Waiting } from "../types/waiting.ts";
import { argsMax } from "../tools/manifest.ts";
import type { HistoryIndex } from "../history/index.ts";
import { secretFinding } from "../policy/egress.ts";
import type { RoutineStore } from "../routines/index.ts";
import type { MemoryStore } from "../../memory/index.ts";
import { answerOffers, correctionOffer, factFromSentence, rememberRequest, routineOffer } from "./offers.ts";
import type { PendingOffer } from "./offers.ts";
import { errorMessage, newId } from "../utils.ts";
import { entitiesOfTask, matchEntities, recalledOfEntities } from "./entities.ts";
import { foldSession, SessionLog } from "./log.ts";
import { routeMessage } from "./router.ts";
import type { ActiveTaskView } from "./router.ts";
import type { Channel, Clarify, MessageDestination, MessageReply, ResumeOffer, SessionData, SessionEvent, SessionOp, Turn } from "./types.ts";

/** Lo que la sesión usa del motor y la fachada de tareas. */
export interface SessionDeps {
  readonly tasks: TaskManager;
  readonly decision: Pick<IActionDecision, "isAnswer" | "routeMessage">;
  readonly llm: Pick<EngineLLM, "generateFinalFromView" | "proposeMemoryFact" | "generateChat">;
  /** Carpeta del log; `null` = solo en memoria (pruebas). */
  readonly dir: string | null;
  /** Modo por defecto de las tareas que lanza la sesión. */
  readonly defaultMode?: () => TaskMode;
  /** Memoria de hechos, rutinas e historial (doc 06). Sin ellos, la sesión no ofrece guardar nada. */
  readonly memory?: MemoryStore;
  readonly routines?: RoutineStore;
  readonly history?: HistoryIndex;
}

/** Lo que el usuario eligió ante una oferta de guardar: con `save`, puede corregir la clave y el valor (hecho) o poner la frase y el nombre (rutina). */
export interface PendingChoice {
  readonly choice: "save" | "discard";
  readonly key?: string;
  readonly value?: string;
  readonly trigger?: string;
  readonly name?: string;
}

const CLARIFY_QUESTION = (request: string): string => `¿Es para la tarea en curso («${clip(request, 80)}») o es algo nuevo?`;
const MAX_STATUS_ITEMS = 6;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export type ClarifyChoice = "task" | "new";
export type OfferChoice = "redo" | "skip" | "no";

export class SessionManager {
  private data: SessionData;
  private readonly log: SessionLog;
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private readonly stopFinished: () => void;
  /** Tareas lanzadas desde una rutina o la oferta de seguir: no se ofrecen como rutina nueva. */
  private readonly seeded = new Set<string>();

  constructor(private readonly deps: SessionDeps) {
    this.log = new SessionLog(deps.dir);
    this.data = this.log.load();
    this.stopFinished = deps.tasks.onFinished((ctx) => this.onTaskFinished(ctx));
    this.offerAfterRestart();
    // Pedidos que quedaron en cola antes del reinicio: si no hay una oferta abierta, sigue el primero (con oferta, al resolverla).
    if (this.data.offer === null) this.launchNext();
  }

  close(): void {
    this.stopFinished();
  }

  get snapshot(): SessionData {
    return this.data;
  }

  addEventListener(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  // ───────────────────────── Entrada ─────────────────────────

  /** Un mensaje del usuario, desde cualquier canal. */
  async message(text: string, channel: Channel, mode?: TaskMode): Promise<MessageReply> {
    const message = text.trim();
    const taskMode = mode ?? this.deps.defaultMode?.() ?? "reactive";
    const remember = this.deps.memory === undefined ? null : rememberRequest(message);
    if (remember !== null) return this.proposeFact(message, remember, channel);
    const activeId = this.activeTaskId();
    const ctx = activeId === null ? null : this.deps.tasks.contextOf(activeId);
    // La tarea activa ya cerró pero su cierre todavía no llegó a la sesión: el pedido va a la cola, que se lanza enseguida.
    if (activeId !== null && (ctx === null || ctx.isClosed())) return this.enqueue(message, channel, taskMode);

    const waiting = activeId === null ? null : this.deps.tasks.waitingOf(activeId);
    const view = ctx === null ? null : this.activeView(ctx, waiting);
    // El enrutador y la charla contestan al usuario: van por el carril interactivo, delante de la próxima consulta de la tarea (doc 05 §7).
    const routed = await interactive(() => routeMessage(this.deps.decision, view, message));
    // La tarea cerró mientras el enrutador pensaba: el mensaje ya no tiene a quién ir, es un pedido nuevo.
    if (activeId !== null && this.activeTaskId() !== activeId) {
      return this.activeTaskId() === null ? this.launch(message, channel, taskMode) : this.enqueue(message, channel, taskMode);
    }
    switch (routed.kind) {
      case "new_task":
        return this.launch(message, channel, taskMode);
      case "clarify":
        return this.askClarify(message, channel, taskMode, activeId as string, ctx?.task.request ?? "");
      case "new_request":
        return this.enqueue(message, channel, taskMode);
      default:
        return this.toTask(routed.kind, message, channel, activeId as string, waiting);
    }
  }

  /** La elección del usuario ante una duda del enrutador. */
  async resolveClarify(id: string, choice: ClarifyChoice): Promise<MessageReply | null> {
    const pending = this.data.clarify;
    if (pending === null || pending.id !== id) return null;
    this.apply({ op: "clarify", clarify: null });
    const activeId = this.activeTaskId();
    if (choice === "new" || activeId === null || activeId !== pending.taskId) {
      return activeId === null ? this.launch(pending.text, pending.channel, pending.mode, false) : this.enqueue(pending.text, pending.channel, pending.mode, false);
    }
    const waiting = this.deps.tasks.waitingOf(activeId);
    return this.toTask(waiting?.kind === "question" ? "answer" : "correction", pending.text, pending.channel, activeId, waiting, false);
  }

  /** La respuesta a la oferta de seguir tras un reinicio: `redo` repite el ítem que estaba en vuelo, `skip` lo da por hecho, `no` la descarta. */
  resolveOffer(id: string, choice: OfferChoice, channel: Channel): MessageReply | null {
    const offer = this.data.offer;
    if (offer === null || offer.id !== id) return null;
    this.apply({ op: "offer", offer: null });
    this.emit({ type: "session_offer", offer: null });
    const declined = (text: string): MessageReply => {
      const reply = this.rootSays(text, channel, "chat");
      this.launchNext();
      return reply;
    };
    if (choice === "no") return declined("Listo, no sigo con esa tarea.");
    const items = [...(choice === "redo" && offer.uncertain !== null ? [offer.uncertain] : []), ...offer.remaining];
    if (items.length === 0) return declined("No quedaba nada pendiente de esa tarea.");
    if (this.activeTaskId() !== null) return this.enqueue(offer.request, channel, offer.mode, false);
    return this.launch(offer.request, channel, offer.mode, false, { seedItems: items, resumeOf: offer.taskId });
  }

  // ───────────────────────── Destinos ─────────────────────────

  private toTask(route: Exclude<MessageDestination, "new_task" | "queued" | "clarify" | "memory">, text: string, channel: Channel, taskId: string, waiting: Waiting | null, recordUser = true): MessageReply | Promise<MessageReply> {
    if (recordUser) this.userSays(text, channel, route, taskId);
    const tasks = this.deps.tasks;
    switch (route) {
      case "answer": {
        const done = tasks.answer(taskId, text);
        if (done === "ok") return { route, taskId };
        // La pregunta ya no estaba (se resolvió en el medio): va como nota.
        tasks.note(taskId, text);
        return this.rootSays("La pregunta ya estaba resuelta; lo anoto para la tarea.", channel, "correction", taskId);
      }
      case "correction": {
        // Con una aprobación pendiente, la corrección es la instrucción del rechazo; con la lista esperando revisión, el cambio a la lista; si no, una nota al buzón.
        if (waiting?.kind === "approval" && tasks.denyCall(taskId, text, waiting.request.id) === "ok") return { route, taskId };
        if (waiting?.kind === "list" && tasks.modifyList(taskId, text, waiting.request.id) === "ok") return { route, taskId };
        tasks.note(taskId, text);
        const stated = this.deps.memory === undefined ? null : correctionOffer(text);
        if (stated !== null) this.addPending({ kind: "memory", id: newId("mem"), ...stated, origin: "correction", taskId });
        return this.rootSays("Anotado: lo aplico al terminar lo que estoy haciendo.", channel, route, taskId);
      }
      case "status":
        return this.rootSays(this.statusText(taskId), channel, route, taskId);
      case "chat":
        return this.chat(text, channel, taskId);
    }
  }

  private launch(text: string, channel: Channel, mode: TaskMode, recordUser = true, resume?: { readonly seedItems: readonly string[]; readonly resumeOf: string }): MessageReply {
    // Una rutina se activa por su frase (por código) y siembra el plan con sus ítems (doc 06 §4).
    const routine = resume === undefined ? (this.deps.routines?.match(text) ?? null) : null;
    const thread = this.threadFor(text, resume);
    const dto = this.deps.tasks.start(text, mode, routine === null ? thread : { ...thread, seedItems: routine.items });
    const taskId = dto.task.id;
    if (routine !== null || resume !== undefined) this.seeded.add(taskId);
    if (recordUser) this.userSays(text, channel, "new_task", taskId);
    if (routine !== null) this.addTurn({ from: "root", channel, text: `Rutina «${routine.name}»: ${routine.items.length} pasos.`, taskId });
    this.apply({ op: "task", taskId });
    this.apply({ op: "active", taskId });
    this.emit({ type: "session_task", taskId, channel });
    return { route: "new_task", taskId };
  }

  private enqueue(text: string, channel: Channel, mode: TaskMode, recordUser = true): MessageReply {
    if (recordUser) this.userSays(text, channel, "queued");
    this.apply({ op: "enqueue", request: { id: newId("queued"), at: Date.now(), text, channel, mode } });
    const active = this.activeTaskId();
    const request = active === null ? null : this.deps.tasks.contextOf(active)?.task.request;
    return this.rootSays(request ? `Lo anoto; lo hago cuando termine «${clip(request, 80)}».` : "Lo anoto; lo hago enseguida.", channel, "queued");
  }

  private askClarify(text: string, channel: Channel, mode: TaskMode, taskId: string, request: string): MessageReply {
    this.userSays(text, channel, "clarify", taskId);
    const clarify: Clarify = { id: newId("clarify"), taskId, text, channel, mode };
    this.apply({ op: "clarify", clarify });
    const question = CLARIFY_QUESTION(request);
    this.rootSays(question, channel, "clarify", taskId);
    return { route: "clarify", taskId, clarify: { id: clarify.id, question } };
  }

  /**
   * Charla con una tarea en curso: el generativo contesta corto (etapa `chat`), sin tocar la tarea. Sin esa etapa, con una vista final vacía (la respuesta final está hecha para
   * resumir resultados: en la prueba con modelos reales contestaba en inglés sobre «la tarea»).
   */
  private async chat(text: string, channel: Channel, taskId: string): Promise<MessageReply> {
    let reply: string;
    try {
      if (this.deps.llm.generateChat !== undefined) {
        const task = this.deps.tasks.contextOf(taskId)?.task.request ?? null;
        return this.rootSays((await this.deps.llm.generateChat({ message: text, task })).response, channel, "chat", taskId);
      }
      const scratch = create.context({ id: newId("chat"), request: text, mode: "reactive" }, CHAT_LIMITS);
      const view = renderFinal(scratch.view.forFinal(finalViewOptions()), finalRenderOptions()).text;
      reply = (await interactive(() => this.deps.llm.generateFinalFromView({ view }))).response;
    } catch (error) {
      console.warn(`[Session] la charla no tuvo respuesta: ${errorMessage(error)}`);
      reply = "Ahora no puedo contestar eso; sigo con la tarea.";
    }
    return this.rootSays(reply, channel, "chat", taskId);
  }

  // ───────────────────────── Estado por código ─────────────────────────

  /** «¿Cómo va?» desde el contexto de la tarea, sin modelo. */
  statusText(taskId: string): string {
    const ctx = this.deps.tasks.contextOf(taskId);
    if (ctx === null) return "No encuentro esa tarea.";
    const plan = [...ctx.find("plan", {})].sort((a, b) => a.order - b.order);
    const running = plan.find((i) => i.state === "running");
    const done = plan.filter((i) => i.state === "done").map((i) => i.goal);
    const pending = plan.filter((i) => i.state === "pending").map((i) => i.goal);
    const list = (items: readonly string[]): string =>
      items.slice(0, MAX_STATUS_ITEMS).map((i) => `«${clip(i, 70)}»`).join(", ") + (items.length > MAX_STATUS_ITEMS ? ` y ${items.length - MAX_STATUS_ITEMS} más` : "");
    const lines: string[] = [];
    if (plan.length === 0) lines.push(`Estoy armando el plan para «${clip(ctx.task.request, 80)}».`);
    if (running !== undefined) lines.push(`Estoy con ${list([running.goal])}.`);
    if (done.length > 0) lines.push(`Listo: ${list(done)}.`);
    if (pending.length > 0) lines.push(`Falta: ${list(pending)}.`);
    const waiting = this.deps.tasks.waitingOf(taskId);
    if (waiting?.kind === "approval") lines.push(`Espero tu aprobación para ${waiting.request.tool}.`);
    if (waiting?.kind === "question") lines.push(`Espero tu respuesta: ${waiting.question.question}`);
    if (waiting?.kind === "list") lines.push("Espero que revises la lista.");
    return lines.join("\n");
  }

  // ───────────────────────── Cierre de tareas ─────────────────────────

  private onTaskFinished(ctx: TaskContext): void {
    const taskId = ctx.task.id;
    if (!this.data.tasks.includes(taskId)) return;
    const snapshot = ctx.snapshot();
    const entities = entitiesOfTask(snapshot, Date.now());
    if (entities.length > 0) this.apply({ op: "entities", entities });
    const result = ctx.result;
    if (result !== null && result.origin === "model" && (ctx.task.state === "completed" || ctx.task.state === "partial")) {
      this.apply({ op: "last", last: { id: taskId, request: ctx.task.request, answer: result.text } });
    }
    if (result !== null) this.addTurn({ from: "root", channel: this.channelOf(taskId), text: result.text, taskId });
    this.deps.history?.append({
      id: taskId,
      at: Date.now(),
      request: ctx.task.request,
      state: ctx.task.state,
      answer: result?.origin === "model" ? result.text : "",
      entities: entities.filter((e) => e.kind !== "answer").map((e) => ({ kind: e.kind, value: e.value })),
    });
    this.offerAfterTask(snapshot);
    if (this.data.active === taskId) this.apply({ op: "active", taskId: null });
    if (this.data.clarify?.taskId === taskId) this.apply({ op: "clarify", clarify: null });
    this.launchNext();
  }

  // ───────────────────────── Memoria y rutinas (doc 06) ─────────────────────────

  /** «Acordate que…»: el generativo propone el par (o, sin él, una regla por código) y el usuario lo confirma. */
  private async proposeFact(message: string, sentence: string, channel: Channel): Promise<MessageReply> {
    this.userSays(message, channel, "memory");
    let fact: { key: string; value: string } | null = null;
    if (this.deps.llm.proposeMemoryFact !== undefined) {
      try {
        fact = (await this.deps.llm.proposeMemoryFact({ message: sentence })).fact;
      } catch (error) {
        console.warn(`[Session] la propuesta de memoria no respondió (${errorMessage(error)}); se usa la regla por código.`);
      }
    }
    fact ??= factFromSentence(sentence);
    if (fact === null) return this.rootSays("No entendí qué dato querés que recuerde. Probá con «acordate que <qué> es <valor>».", channel, "memory");
    const offer: PendingOffer = { kind: "memory", id: newId("mem"), key: fact.key, value: fact.value, origin: "explicit", taskId: null };
    this.addPending(offer);
    const reply = this.rootSays(`¿Recuerdo que «${offer.key}» es «${offer.value}»?`, channel, "memory");
    return { ...reply, pending: offer };
  }

  /** Al cerrar una tarea: recordar los datos que hubo que preguntar, o guardarla como rutina. */
  private offerAfterTask(snapshot: ReturnType<TaskContext["snapshot"]>): void {
    const taskId = snapshot.task.id;
    if (this.deps.memory !== undefined) {
      const known = this.deps.memory.list();
      for (const fact of answerOffers(snapshot)) {
        if (known.some((k) => k.value === fact.value)) continue;
        this.addPending({ kind: "memory", id: newId("mem"), ...fact, origin: "answer", taskId });
      }
    }
    if (this.deps.routines !== undefined && !this.seeded.has(taskId)) {
      const items = routineOffer(snapshot);
      if (items !== null) this.addPending({ kind: "routine", id: newId("routine"), taskId, request: snapshot.task.request, items });
    }
    this.seeded.delete(taskId);
  }

  /** La elección ante una oferta de guardar. `null` si ya no estaba abierta. */
  resolvePending(id: string, answer: PendingChoice): { readonly ok: boolean; readonly message: string } | null {
    const offer = this.data.pending.find((o) => o.id === id);
    if (offer === undefined) return null;
    const close = (ok: boolean, message: string): { ok: boolean; message: string } => {
      if (ok) {
        this.apply({ op: "pending_done", id });
        this.emit({ type: "session_pending", offer: null, done: id });
      }
      return { ok, message };
    };
    if (answer.choice === "discard") return close(true, offer.kind === "memory" ? "No lo guardo." : "No guardo la rutina.");
    if (offer.kind === "memory") {
      const memory = this.deps.memory;
      if (memory === undefined) return close(false, "La memoria no está disponible.");
      const key = answer.key?.trim() || offer.key;
      const value = answer.value?.trim() || offer.value;
      // Nunca se guarda un secreto (doc 06 §7): la oferta sigue abierta para corregir el valor o descartarla.
      const secret = secretFinding(`${key} ${value}`);
      if (secret !== null) return close(false, `No guardo eso: ${secret.reason}.`);
      const written = memory.upsert({ key, value, origin: offer.origin });
      return written.ok ? close(true, `${written.replaced ? "Actualicé" : "Guardé"} «${key}»: ${value}.`) : close(false, written.reason);
    }
    const routines = this.deps.routines;
    if (routines === undefined) return close(false, "Las rutinas no están disponibles.");
    const trigger = answer.trigger?.trim() ?? "";
    if (trigger === "") return close(false, "Decime con qué frase la activo.");
    const saved = routines.save({ name: answer.name?.trim() || trigger, triggers: [trigger], items: offer.items });
    return saved.ok ? close(true, `Guardé la rutina «${saved.routine.name}»: decí «${trigger}» para correrla.`) : close(false, saved.reason);
  }

  private addPending(offer: PendingOffer): void {
    this.apply({ op: "pending", offer });
    this.emit({ type: "session_pending", offer });
  }

  private launchNext(): void {
    if (this.activeTaskId() !== null) return;
    const next = this.data.queue[0];
    if (next === undefined) return;
    this.apply({ op: "dequeue", id: next.id });
    try {
      this.launch(next.text, next.channel, next.mode, false);
    } catch (error) {
      console.error(`[Session] no se pudo lanzar el pedido en cola: ${errorMessage(error)}`);
    }
  }

  // ───────────────────────── Hilo ─────────────────────────

  private threadFor(text: string, resume?: { readonly seedItems: readonly string[]; readonly resumeOf: string }): TaskThread {
    const last = this.data.last;
    const previous = last === null ? [] : this.data.entities.filter((e) => e.taskId === last.id);
    // Al seguir una tarea cortada, sus entidades entran siempre (no hay continuación que preguntar: es la misma tarea).
    const matched = resume === undefined ? matchEntities(this.data.entities, text, last?.id ?? null) : this.data.entities.filter((e) => e.taskId === resume.resumeOf);
    return {
      previousTask: last === null || resume !== undefined ? null : previousTaskOf(last.request, last.answer),
      previousTaskId: last?.id ?? null,
      sessionEntities: { previous: recalledOfEntities(previous, ""), matched: recalledOfEntities(matched, "m") },
      ...(resume === undefined ? {} : { seedItems: resume.seedItems }),
    };
  }

  // ───────────────────────── Reinicio ─────────────────────────

  /** Al arrancar: si la tarea activa de la sesión quedó cortada por el reinicio, se ofrece seguir con lo que faltaba (doc 05 §8). */
  private offerAfterRestart(): void {
    const activeId = this.data.active;
    if (activeId === null) return;
    this.apply({ op: "active", taskId: null });
    const ctx = this.deps.tasks.contextOf(activeId);
    if (ctx === null || ctx.task.stopReason !== "restart") return;
    const snapshot = ctx.snapshot();
    const entities = entitiesOfTask(snapshot, Date.now());
    if (entities.length > 0) this.apply({ op: "entities", entities });
    const plan = [...snapshot.plan].sort((a, b) => a.order - b.order);
    const done = plan.filter((i) => i.state === "done").map((i) => i.goal);
    const remaining = plan.filter((i) => i.state === "pending").map((i) => i.goal);
    const uncertain = plan.find((i) => i.state === "running")?.goal ?? null;
    if (remaining.length === 0 && uncertain === null && done.length > 0) return;
    const offer: ResumeOffer = { id: newId("offer"), taskId: activeId, request: ctx.task.request, mode: ctx.task.mode, done, remaining: remaining.length === 0 && uncertain === null ? [ctx.task.request] : remaining, uncertain };
    this.apply({ op: "offer", offer });
    const parts = [`Se reinició mientras hacía «${clip(ctx.task.request, 80)}».`];
    if (done.length > 0) parts.push(`Quedó hecho: ${done.map((d) => `«${clip(d, 60)}»`).join(", ")}.`);
    if (uncertain !== null) parts.push(`No sé si llegó a terminar «${clip(uncertain, 60)}».`);
    if (offer.remaining.length > 0) parts.push(`Faltaba: ${offer.remaining.map((r) => `«${clip(r, 60)}»`).join(", ")}.`);
    parts.push("¿Sigo?");
    this.addTurn({ from: "root", channel: this.channelOf(activeId), text: parts.join(" "), taskId: activeId });
    this.emit({ type: "session_offer", offer });
  }

  // ───────────────────────── Internos ─────────────────────────

  /** La tarea activa de la sesión, si sigue siendo conocida. */
  private activeTaskId(): string | null {
    return this.data.active;
  }

  private activeView(ctx: TaskContext, waiting: Waiting | null): ActiveTaskView {
    const items = ctx
      .find("plan", {})
      .filter((i) => i.state === "pending" || i.state === "running")
      .map((i) => i.goal);
    return { request: ctx.task.request, items, question: waiting?.kind === "question" ? waiting.question.question : null };
  }

  private channelOf(taskId: string): Channel {
    return this.data.turns.find((t) => t.taskId === taskId && t.from === "user")?.channel ?? "ui";
  }

  private userSays(text: string, channel: Channel, routedTo: MessageDestination, taskId?: string): void {
    this.addTurn({ from: "user", channel, text, routedTo, ...(taskId === undefined ? {} : { taskId }) });
  }

  private rootSays(text: string, channel: Channel, route: MessageDestination, taskId?: string): MessageReply {
    this.addTurn({ from: "root", channel, text, ...(taskId === undefined ? {} : { taskId }) });
    return { route, reply: text, ...(taskId === undefined ? {} : { taskId }) };
  }

  private addTurn(turn: Omit<Turn, "id" | "at">): void {
    const full: Turn = { id: newId("turn"), at: Date.now(), ...turn };
    this.apply({ op: "turn", turn: full });
    this.emit({ type: "session_turn", turn: full });
  }

  private apply(op: SessionOp): void {
    this.log.append(op);
    this.data = foldSession(this.data, op);
  }

  private emit(event: SessionEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("[Session] un suscriptor falló:", errorMessage(error));
      }
    }
  }
}

const CHAT_LIMITS = {
  summaryMax: BUDGET.summaryMax,
  argsStringMax: argsMax(BUDGET.argsStringDefault),
  factValueMax: BUDGET.factValueMax,
  jsonMaxDepth: BUDGET.jsonMaxDepth,
  recalledKeyMax: BUDGET.recalledKeyMax,
  recalledValueMax: BUDGET.recalledValueMax,
  threadValueMax: BUDGET.threadValueMax,
  now: () => Date.now(),
};
