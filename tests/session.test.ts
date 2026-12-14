/**
 * La sesión (doc de rediseño 05): el enrutador, el log, las entidades, el buzón del plan, el carril de inferencia y `SessionManager` sobre un `TaskManager` real con
 * modelos simulados.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { JarvisConfig } from "../src/core/config/schema.ts";
import type { EngineLLM, MessageRoute } from "../src/core/contracts.ts";
import { Plan } from "../src/core/engine/task/plan.ts";
import type { EngineServices } from "../src/core/engine/shared/services.ts";
import { InferenceLane, currentPriority, interactive } from "../src/core/models/lane.ts";
import { withoutQuestions } from "../src/core/models/qwen.ts";
import { createRefVault } from "../src/core/refs/refVault.ts";
import { matchEntities, recalledOfEntities } from "../src/core/session/entities.ts";
import { emptySession, foldSession, SessionLog } from "../src/core/session/log.ts";
import { isStatusQuestion, routeMessage } from "../src/core/session/router.ts";
import { SessionManager } from "../src/core/session/session.ts";
import type { SessionDeps } from "../src/core/session/session.ts";
import type { Entity, SessionEvent } from "../src/core/session/types.ts";
import { TaskManager } from "../src/core/tasks/manager.ts";
import { EMPTY_BLACKLIST } from "./fixtures.ts";
import { newContext } from "./fixtures.ts";

// ───────────────────────── Enrutador ─────────────────────────

const routes = (p: Partial<Record<MessageRoute, number>>) => ({
  routeMessage: async () => ({ probabilities: { correction: 0, status: 0, chat: 0, new_request: 0, ...p }, rawInput: "", rawOutput: "" }),
});
const running = { request: "ordenar descargas", items: ["mover pdfs"], question: null };

test("enrutador: sin tarea en curso todo lanza una tarea, sin consultar al modelo", async () => {
  assert.deepEqual(await routeMessage({}, null, "hola"), { kind: "new_task" });
});

test("enrutador: con una tarea, gana la opción más probable; si las dos primeras quedan cerca, duda", async () => {
  assert.deepEqual(await routeMessage(routes({ status: 0.9, chat: 0.05 }), running, "¿cómo va?"), { kind: "status" });
  assert.deepEqual(await routeMessage(routes({ correction: 0.5, new_request: 0.45 }), running, "y los zip"), { kind: "clarify", why: "message_route" });
  assert.deepEqual(await routeMessage({}, running, "x"), { kind: "clarify", why: "unavailable" }, "sin el punto, pregunta");
  const failing = { routeMessage: async () => Promise.reject(new Error("caído")) };
  assert.deepEqual(await routeMessage(failing, running, "x"), { kind: "clarify", why: "unavailable" });
});

test("enrutador: con una pregunta abierta, `is_answer` decide; en la banda duda y con un no pasa a las cuatro opciones", async () => {
  const asking = { ...running, question: "¿Qué carpeta?" };
  const isAnswer = (p: number) => ({ isAnswer: async () => ({ answers: p, rawInput: "", rawOutput: "" }), ...routes({ chat: 0.9 }) });
  assert.deepEqual(await routeMessage(isAnswer(0.95), asking, "Descargas"), { kind: "answer" });
  assert.deepEqual(await routeMessage(isAnswer(0.5), asking, "mmm"), { kind: "clarify", why: "is_answer" });
  assert.deepEqual(await routeMessage(isAnswer(0.05), asking, "¿qué hora es?"), { kind: "chat" });
  assert.deepEqual(await routeMessage({}, asking, "Descargas"), { kind: "answer" }, "sin el punto, el mensaje es la respuesta");
});

// ───────────────────────── Log y entidades ─────────────────────────

test("enrutador: las preguntas cortas de estado van a `status` por código, sin el modelo; las más largas, al modelo", async () => {
  for (const m of ["¿cómo vas?", "cómo va", "¿Y cómo vas con eso?", "¿te falta mucho?", "¿ya terminaste?", "¿en qué andás?"]) assert.equal(isStatusQuestion(m), true, m);
  for (const m of ["¿cómo va el clima en Rosario?", "cómo vas a hacer para buscarlo en D", "hola"]) assert.equal(isStatusQuestion(m), false, m);
  const never = { routeMessage: async () => assert.fail("no se consulta") } as never;
  assert.deepEqual(await routeMessage(never, { request: "x", items: [], question: null }, "¿cómo vas?"), { kind: "status" });
});

test("charla: las preguntas del modelo se sacan (enteras o desde la coma); si solo había preguntas, no queda nada", () => {
  assert.equal(withoutQuestions("Buen día, ¿en qué puedo ayudarte hoy?"), "Buen día.");
  assert.equal(withoutQuestions("Las hojas son útiles. ¿Querés ayuda?"), "Las hojas son útiles.");
  assert.equal(withoutQuestions("You're very welcome! Anything else?"), "You're very welcome!");
  assert.equal(withoutQuestions("¡De nada! Si necesitás algo, avisame."), "¡De nada! Si necesitás algo, avisame.");
  assert.equal(withoutQuestions("How are you?"), "");
});

test("log: lo que se agrega se recupera al cargar, y la cola sale por id", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-session-"));
  const log = new SessionLog(dir);
  const ops = [
    { op: "task", taskId: "t1" },
    { op: "active", taskId: "t1" },
    { op: "enqueue", request: { id: "q1", at: 1, text: "después", channel: "ui", mode: "reactive" } },
    { op: "enqueue", request: { id: "q2", at: 2, text: "más tarde", channel: "telegram", mode: "reactive" } },
    { op: "dequeue", id: "q1" },
  ] as const;
  for (const op of ops) log.append(op);
  const loaded = log.load();
  assert.equal(loaded.active, "t1");
  assert.deepEqual(loaded.tasks, ["t1"]);
  assert.deepEqual(loaded.queue.map((q) => q.id), ["q2"]);
  assert.deepEqual(ops.reduce(foldSession, emptySession(loaded.id)).queue, loaded.queue, "el plegado es puro");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("entidades: coinciden por palabra del pedido (sin acentos ni palabras comunes); las respuestas y la tarea excluida no", () => {
  const e = (taskId: string, kind: Entity["kind"], value: string): Entity => ({ taskId, kind, value, at: 0 });
  const all = [e("t1", "file", "C:\\docs\\informe_ventas.xlsx"), e("t1", "answer", "Las ventas subieron"), e("t2", "url", "https://example.com/clima"), e("t3", "file", "C:\\notas\\ventas.md")];
  assert.deepEqual(
    matchEntities(all, "actualizá el informe de VENTAS", "t3").map((x) => x.value),
    ["C:\\docs\\informe_ventas.xlsx"],
  );
  assert.deepEqual(matchEntities(all, "abrí el archivo", null), [], "las palabras comunes no identifican nada");
  const recalled = recalledOfEntities(all.slice(0, 2), "m");
  assert.deepEqual(recalled.map((r) => [r.source, r.key, r.from]), [["session", "file_m1", "t1"], ["session", "answer_m1", "t1"]]);
});

// ───────────────────────── Buzón del plan ─────────────────────────

test("buzón: lo pendiente se rehace con la nota; lo que sigue igual conserva su id, lo demás cae `replanned` y lo nuevo entra con origen `note`", () => {
  const ctx = newContext("reactive");
  const plan = new Plan(ctx);
  plan.seed(["leer a", "leer b", "resumir"], "initial");
  const first = plan.head;
  assert.ok(first);
  plan.start(first);
  plan.complete(first);
  const keep = ctx.find("plan", {}).find((i) => i.goal === "resumir");
  const added = plan.applyNote(["leer c", "resumir"]);
  const items = ctx.find("plan", {});
  assert.equal(items.find((i) => i.goal === "leer a")?.state, "done", "lo hecho no se toca");
  assert.equal(items.find((i) => i.goal === "leer b")?.dropReason, "replanned");
  assert.equal(items.find((i) => i.goal === "resumir")?.id, keep?.id);
  assert.equal(added.length, 1);
  assert.equal(items.find((i) => i.id === added[0])?.origin.by, "note");
  assert.deepEqual(plan.pending, ["leer c", "resumir"]);
});

// ───────────────────────── Carril de inferencia ─────────────────────────

test("carril: una consulta por vez; la interactiva pasa delante de la de tarea que espera, y un abort la saca de la cola", async () => {
  const lane = new InferenceLane();
  const order: string[] = [];
  const releaseFirst = await lane.acquire("task");
  const task = lane.acquire("task").then((release) => {
    order.push("task");
    release();
  });
  const aborted = new AbortController();
  const gone = lane.acquire("task", aborted.signal).catch((error: Error) => order.push(`abortada: ${error.name}`));
  const chat = lane.acquire("interactive").then((release) => {
    order.push("interactive");
    release();
  });
  aborted.abort();
  await gone;
  assert.equal(lane.pending, 2);
  releaseFirst();
  await Promise.all([task, chat]);
  assert.deepEqual(order, ["abortada: RequestAbortedError", "interactive", "task"]);
  assert.equal(currentPriority(), "task");
  assert.equal(await interactive(async () => currentPriority()), "interactive");
});

// ───────────────────────── SessionManager ─────────────────────────

/** Un TaskManager real; la generación de pendientes espera a `gate` (la tarea queda en curso hasta abrirla). */
function setup(root: string, decision: object, gate: { promise: Promise<void> }) {
  const getConfig = (): JarvisConfig => ({ traceEnabled: false, traceDir: path.join(root, "traces"), qwenModel: "q", decisionModel: "d", autoMode: false }) as JarvisConfig;
  const services: EngineServices = {
    vault: createRefVault({ dir: path.join(root, "refs") }),
    guardScope: { protectedDirs: [], relativeBases: [root] },
    blacklist: EMPTY_BLACKLIST,
    environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
    autoMode: () => false,
  };
  const unused = async (): Promise<never> => {
    throw new Error("no se usa");
  };
  const llm: EngineLLM = {
    generateArgumentsFromView: unused,
    generateQuestion: unused,
    generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
    generatePendingFromView: async () => {
      await gate.promise;
      return { pending: [], rawInput: "", rawOutput: "" };
    },
    generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
  };
  const discovery = { getProvider: () => undefined, getDiscoveredTools: async () => [], getUnavailableServers: () => ({}), validateToolExists: async () => false };
  const fullDecision = { chooseRoute: unused, chooseTool: unused, reviewArgs: unused, verifyResult: unused, checkCompletion: unused, ...decision };
  const tasks = new TaskManager({ decision: fullDecision, registry: discovery, llm }, getConfig, services);
  const session = new SessionManager({ tasks, decision: fullDecision as SessionDeps["decision"], llm: { generateFinalFromView: async () => ({ response: "Son las 10.", rawInput: "", rawOutput: "" }) }, dir: path.join(root, "session") });
  return { tasks, session };
}

const gated = () => {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
};

test("sesión: con una tarea en curso, el estado se arma por código, la charla no toca la tarea y un pedido nuevo espera en la cola hasta que cierra", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-session-"));
  const gate = gated();
  let next: Partial<Record<MessageRoute, number>> = {};
  const { tasks, session } = setup(root, { routeMessage: async () => ({ probabilities: { correction: 0, status: 0, chat: 0, new_request: 0, ...next }, rawInput: "", rawOutput: "" }) }, gate);
  const events: SessionEvent[] = [];
  session.addEventListener((e) => events.push(e));

  const first = await session.message("ordenar descargas", "ui");
  assert.equal(first.route, "new_task");

  next = { status: 0.9 };
  const status = await session.message("¿cómo va?", "ui");
  assert.equal(status.route, "status");
  assert.match(status.reply ?? "", /ordenar descargas/);

  next = { chat: 0.9 };
  assert.deepEqual(await session.message("¿qué hora es?", "ui"), { route: "chat", reply: "Son las 10.", taskId: first.taskId });

  next = { new_request: 0.9 };
  const queued = await session.message("después mandá el mail", "telegram");
  assert.equal(queued.route, "queued");
  assert.equal(session.snapshot.queue.length, 1);
  assert.equal(tasks.list().length, 1, "no lanzó otra tarea");

  gate.open();
  await tasks.drain(5000);
  await tasks.drain(5000);
  assert.equal(session.snapshot.queue.length, 0);
  const launched = events.filter((e) => e.type === "session_task");
  assert.equal(launched.length, 2);
  assert.deepEqual(launched[1], { type: "session_task", taskId: launched[1].type === "session_task" ? launched[1].taskId : "", channel: "telegram" });
  assert.equal(tasks.list().at(-1)?.request, "después mandá el mail");
  fs.rmSync(root, { recursive: true, force: true });
});

test("sesión: una duda se pregunta con botones; «para la tarea» la vuelve nota y «algo nuevo» la encola", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-session-"));
  const gate = gated();
  const { tasks, session } = setup(root, { routeMessage: async () => ({ probabilities: { correction: 0.48, status: 0, chat: 0, new_request: 0.46 }, rawInput: "", rawOutput: "" }) }, gate);
  const first = await session.message("ordenar descargas", "ui");

  const doubt = await session.message("también los zip", "ui");
  assert.equal(doubt.route, "clarify");
  assert.ok(doubt.clarify);
  assert.equal(await session.resolveClarify("otra", "task"), null, "una duda que no es la abierta no se resuelve");
  const asNote = await session.resolveClarify(doubt.clarify.id, "task");
  assert.equal(asNote?.route, "correction");
  assert.match(asNote?.reply ?? "", /Anotado/);
  assert.equal(tasks.note(first.taskId as string, "   "), "invalid_input");

  const again = await session.message("y mandá un mail", "ui");
  assert.equal((await session.resolveClarify(again.clarify?.id ?? "", "new"))?.route, "queued");

  gate.open();
  await tasks.drain(5000);
  await tasks.drain(5000);
  fs.rmSync(root, { recursive: true, force: true });
});

test("sesión: tras un reinicio con la tarea activa cortada, ofrece seguir; «seguir» lanza una tarea nueva sembrada con lo que faltaba", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-session-"));
  const gate = gated();
  const before = setup(root, {}, gate);
  const old = await before.session.message("ordenar descargas", "telegram");
  assert.equal(before.session.snapshot.active, old.taskId);

  // Otro proceso arranca sobre las mismas carpetas: la tarea quedó abierta y se cierra con `restart`.
  const after = setup(root, {}, { promise: Promise.resolve() });
  const offer = after.session.snapshot.offer;
  assert.ok(offer, "hay oferta de seguir");
  assert.equal(offer.taskId, old.taskId);
  assert.deepEqual(offer.remaining, ["ordenar descargas"], "sin plan todavía, falta el pedido entero");
  assert.equal(after.session.snapshot.active, null);
  assert.match(after.session.snapshot.turns.at(-1)?.text ?? "", /Se reinició mientras hacía «ordenar descargas»/);

  assert.equal(after.session.resolveOffer("otra", "skip", "ui"), null);
  const resumed = after.session.resolveOffer(offer.id, "skip", "telegram");
  assert.equal(resumed?.route, "new_task");
  await after.tasks.drain(5000);
  const plan = after.tasks.contextOf(resumed?.taskId as string)?.find("plan", {}) ?? [];
  assert.deepEqual(plan.map((i) => i.goal), ["ordenar descargas"], "el plan empieza con lo que faltaba");
  assert.equal(after.session.snapshot.offer, null);

  gate.open();
  await before.tasks.drain(5000);
  fs.rmSync(root, { recursive: true, force: true });
});
