/**
 * Memoria (doc de rediseño 06): hechos confirmados (`MemoryStore`, ofertas de la sesión, rechazo de secretos), rutinas explícitas e historial de tareas
 * (`core/history`, herramienta `recall_history`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { JarvisConfig } from "../src/core/config/schema.ts";
import type { EngineLLM } from "../src/core/contracts.ts";
import type { EngineServices } from "../src/core/engine/shared/services.ts";
import { HistoryIndex, renderHistory, searchHistory } from "../src/core/history/index.ts";
import type { HistoryEntry } from "../src/core/history/index.ts";
import { secretFinding } from "../src/core/policy/egress.ts";
import { createRefVault } from "../src/core/refs/refVault.ts";
import { matchRoutine, RoutineStore } from "../src/core/routines/index.ts";
import { answerOffers, correctionOffer, factFromSentence, rememberRequest, routineOffer } from "../src/core/session/offers.ts";
import { SessionManager } from "../src/core/session/session.ts";
import type { SessionDeps } from "../src/core/session/session.ts";
import { TaskManager } from "../src/core/tasks/manager.ts";
import { missingArgSummary } from "../src/core/tools/missingArg.ts";
import { readToolResult } from "../src/core/tools/result.ts";
import { createJsonMemoryProvider, MemoryStore, parseFacts } from "../src/memory/index.ts";
import { FilesReadProvider } from "../src/tools/files_read/filesReadProvider.ts";
import { EMPTY_BLACKLIST } from "./fixtures.ts";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-f6-"));

// ───────────────────────── Hechos ─────────────────────────

test("memoria: se agrega, se reemplaza por la misma clave (sin importar acentos ni mayúsculas), se borra y marca el último uso al recuperarse", async () => {
  const dir = tmp();
  const file = path.join(dir, "memory.json");
  let now = 1000;
  const store = new MemoryStore(file, () => now);
  assert.equal(store.upsert({ key: "carpeta de proyectos", value: "D:\\Proy", origin: "explicit" }).ok, true);
  now = 2000;
  const again = store.upsert({ key: "Carpeta de Proyectós", value: "E:\\Proyectos", origin: "correction" });
  assert.ok(again.ok && again.replaced);
  assert.deepEqual(store.list().map((f) => [f.key, f.value, f.origin]), [["Carpeta de Proyectós", "E:\\Proyectos", "correction"]]);
  assert.equal(store.upsert({ key: "", value: "x", origin: "manual" }).ok, false);

  now = 3000;
  const recalled = await createJsonMemoryProvider(file, store).recall("abrí la carpeta de proyectos");
  assert.deepEqual(recalled, [{ key: "Carpeta de Proyectós", value: "E:\\Proyectos" }], "el motor recibe solo clave y valor");
  assert.equal(store.list()[0].lastUsedAt, 3000);
  assert.equal(store.remove("carpeta de proyectos"), true);
  assert.equal(store.remove("carpeta de proyectos"), false);
  assert.deepEqual(store.list(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("memoria: el formato viejo (lista suelta) se sigue leyendo; un origen desconocido se ignora", () => {
  assert.deepEqual(parseFacts([{ key: "a", value: "b", origin: "inventado" }]), [{ key: "a", value: "b" }]);
  assert.deepEqual(parseFacts({ facts: [{ key: "a", value: "b", origin: "answer", createdAt: 5 }] }), [{ key: "a", value: "b", origin: "answer", createdAt: 5 }]);
});

test("secretos: claves, tokens y contraseñas no se guardan; rutas y nombres sí", () => {
  assert.ok(secretFinding("mi clave es sk-abcdefghijklmnopqrstuv"));
  assert.ok(secretFinding("password: hunter2hunter2"));
  assert.ok(secretFinding("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij"));
  assert.equal(secretFinding("carpeta de proyectos C:\\Users\\Ana\\Proyectos"), null);
  assert.equal(secretFinding("email del trabajo ana@empresa.com"), null);
});

test("ofertas: «acordate que…» se detecta por código; un pedido de acción no; las frases «X es Y» y las correcciones con «mi…» dan un par", () => {
  assert.equal(rememberRequest("acordate que mi carpeta de facturas es D:\\Facturas"), "mi carpeta de facturas es D:\\Facturas");
  assert.equal(rememberRequest("/recordar email = ana@x.com"), "email = ana@x.com");
  assert.equal(rememberRequest("guardá el archivo en el escritorio"), null, "es una acción, no un hecho");
  assert.equal(rememberRequest("abrí el navegador"), null);
  assert.equal(rememberRequest("acordate de comprar pan"), null, "un recordatorio sigue como pedido");
  assert.equal(rememberRequest("recordame que mañana tengo turno"), null);
  assert.equal(rememberRequest("no te olvides que mi jefe es Roberto"), "mi jefe es Roberto");
  assert.deepEqual(factFromSentence("mis facturas van en E:\\Contabilidad\\Facturas"), { key: "facturas", value: "E:\\Contabilidad\\Facturas" }, "los dos puntos de la unidad no cortan");
  assert.deepEqual(factFromSentence("servidor: 192.168.1.50"), { key: "servidor", value: "192.168.1.50" });
  assert.equal(factFromSentence("qué hora es en Tokio"), null, "una pregunta no es un dato");
  assert.deepEqual(factFromSentence("mi carpeta de facturas es D:\\Facturas"), { key: "carpeta de facturas", value: "D:\\Facturas" });
  assert.deepEqual(factFromSentence("email = ana@x.com"), { key: "email", value: "ana@x.com" });
  assert.equal(factFromSentence("hola"), null);
  assert.deepEqual(correctionOffer("no, mi carpeta de proyectos es E:\\Proy."), { key: "carpeta de proyectos", value: "E:\\Proy" });
  assert.equal(correctionOffer("usá otra carpeta"), null);
});

test("ofertas: un dato que la tarea tuvo que preguntar y se usó se ofrece recordar; un «sí» o una tarea fallida, no", () => {
  const data = (state: string, answer: string) =>
    ({
      task: { id: "t1", request: "guardá el informe", state },
      plan: [{ id: "i1", goal: "guardar el informe mensual en facturas", state: "done", order: 1 }],
      steps: [{ id: "s1", itemId: "i1", instruction: "guardar" }],
      calls: [
        { id: "c1", stepId: "s1", status: "info_missing", summary: missingArgSummary("path", "empty"), at: 10, args: {} },
        { id: "c2", stepId: "s1", status: "ok", summary: "status: written", at: 30, args: { path: answer } },
      ],
      facts: { answer_s1_1: { value: `¿Dónde lo guardo? -> ${answer}`, stepId: "s1", at: 20 } },
    }) as never;
  const offers = answerOffers(data("completed", "D:\\Facturas"));
  assert.equal(offers.length, 1);
  assert.equal(offers[0].value, "D:\\Facturas");
  assert.match(offers[0].key, /^ruta /);
  assert.deepEqual(answerOffers(data("failed", "D:\\Facturas")), []);
  assert.deepEqual(answerOffers(data("completed", "sí")), []);
});

test("ofertas: una tarea de varios ítems que terminó bien se ofrece como rutina", () => {
  const plan = [
    { id: "a", goal: "abrir VS Code", state: "done", order: 1 },
    { id: "b", goal: "poner la playlist", state: "done", order: 2 },
  ];
  assert.deepEqual(routineOffer({ task: { state: "completed" }, plan } as never), ["abrir VS Code", "poner la playlist"]);
  assert.equal(routineOffer({ task: { state: "partial" }, plan } as never), null);
  assert.equal(routineOffer({ task: { state: "completed" }, plan: plan.slice(0, 1) } as never), null);
});

// ───────────────────────── Rutinas ─────────────────────────

test("rutinas: se activan por su frase (sin acentos, con hasta dos palabras de más); una frase ya usada no se repite", () => {
  const dir = tmp();
  const store = new RoutineStore(path.join(dir, "routines.json"));
  assert.equal(store.save({ name: "Modo trabajo", triggers: ["modo trabajo"], items: ["abrir VS Code", "silenciar notificaciones"] }).ok, true);
  assert.equal(store.match("Activá el MODO TRABAJO")?.name, "Modo trabajo");
  assert.equal(store.match("modo trabajo")?.name, "Modo trabajo");
  assert.equal(store.match("buscá en internet qué es el modo trabajo remoto en empresas"), null, "un pedido largo que la nombra no la activa");
  assert.equal(store.match("trabajo modo"), null, "las palabras van en orden");
  const clash = store.save({ name: "Otra", triggers: ["Modo Trabajo"], items: ["x"] });
  assert.ok(!clash.ok && /ya activa/.test(clash.reason));
  assert.equal(store.save({ name: "Vacía", triggers: ["vacía"], items: [] }).ok, false);
  assert.equal(store.remove("modo trabajo"), true);
  assert.deepEqual(store.list(), []);
  assert.equal(matchRoutine([], "hola"), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────────── Historial ─────────────────────────

const entry = (id: string, at: number, request: string, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({ id, at, request, state: "completed", answer: "", entities: [], ...extra });

test("historial: busca por palabras, fecha y tipo de entidad; lo más parecido primero y a igualdad lo más reciente", () => {
  const all = [
    entry("t1", 1000, "armá el informe de Mendoza", { entities: [{ kind: "file", value: "D:\\Informes\\mendoza.docx" }] }),
    entry("t2", 2000, "buscá el clima en Mendoza"),
    entry("t3", 3000, "poné música"),
  ];
  assert.deepEqual(searchHistory(all, { query: "informe Mendoza" }).map((e) => e.id), ["t1", "t2"]);
  assert.deepEqual(searchHistory(all, { query: "mendoza", kind: "file" }).map((e) => e.id), ["t1"]);
  assert.deepEqual(searchHistory(all, { from: 1500 }).map((e) => e.id), ["t3", "t2"]);
  assert.match(renderHistory(searchHistory(all, { query: "mendoza", kind: "file" })), /file: D:\\Informes\\mendoza\.docx/);
  assert.match(renderHistory([]), /^status: empty/);
});

test("historial: las entradas vencidas no se cargan; la respuesta se recorta", () => {
  const dir = tmp();
  const file = path.join(dir, "history.jsonl");
  const day = 86_400_000;
  const index = new HistoryIndex(file, () => 400 * day, 365);
  index.append(entry("viejo", 10 * day, "algo de hace mucho"));
  index.append(entry("nuevo", 399 * day, "algo de ayer", { answer: "x".repeat(2000) }));
  const loaded = index.load();
  assert.deepEqual(loaded.map((e) => e.id), ["nuevo"]);
  assert.ok(loaded[0].answer.length <= 500);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("recall_history: valida fechas y tipo, pide algo que buscar y devuelve las tareas encontradas", async () => {
  const seen: unknown[] = [];
  const provider = new FilesReadProvider({
    history: (q) => {
      seen.push(q);
      return [entry("t1", Date.UTC(2026, 11, 1, 15), "armá el informe")];
    },
  });
  const ok = await provider.callTool("recall_history", { query: "informe", from: "2026-12-01", kind: "file" });
  assert.equal(ok.isError, false);
  assert.match(readToolResult(ok)?.text ?? "", /status: found 1[\s\S]*request: armá el informe/);
  assert.equal((seen[0] as { query: string }).query, "informe");
  assert.equal(typeof (seen[0] as { from: number }).from, "number");
  assert.equal((await provider.callTool("recall_history", { from: "1/12/2026" })).isError, true);
  assert.equal((await provider.callTool("recall_history", { kind: "planeta" })).isError, true);
  assert.equal((await provider.callTool("recall_history", {})).isError, true);
  assert.equal((await new FilesReadProvider().callTool("recall_history", { query: "x" })).isError, true, "sin índice, no hay historial");

  // Con `kind` sin resultados, se busca sin el filtro y se avisa.
  const byKind = new FilesReadProvider({ history: (q) => (q.kind === undefined ? [entry("t2", 5, "listá la carpeta Descargas")] : []) });
  const relaxed = readToolResult(await byKind.callTool("recall_history", { query: "Descargas", kind: "folder" }))?.text ?? "";
  assert.match(relaxed, /status: found 1[\s\S]*nothing matched kind 'folder'/);
});

// ───────────────────────── Sesión ─────────────────────────

function setup(root: string, proposer?: EngineLLM["proposeMemoryFact"]) {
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
    generatePendingFromView: async () => ({ pending: [], rawInput: "", rawOutput: "" }),
    generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
  };
  const discovery = { getProvider: () => undefined, getDiscoveredTools: async () => [], getUnavailableServers: () => ({}), validateToolExists: async () => false };
  const decision = { chooseRoute: unused, chooseTool: unused, reviewArgs: unused, verifyResult: unused, checkCompletion: unused };
  const tasks = new TaskManager({ decision, registry: discovery, llm }, getConfig, services);
  const memory = new MemoryStore(path.join(root, "memory.json"));
  const routines = new RoutineStore(path.join(root, "routines.json"));
  const history = new HistoryIndex(path.join(root, "history.jsonl"));
  const session = new SessionManager({
    tasks,
    decision: decision as unknown as SessionDeps["decision"],
    llm: { generateFinalFromView: llm.generateFinalFromView, ...(proposer === undefined ? {} : { proposeMemoryFact: proposer }) },
    dir: path.join(root, "session"),
    memory,
    routines,
    history,
  });
  return { tasks, session, memory, routines, history };
}

test("sesión: «acordate que…» propone el par (con el generativo) y solo se guarda al confirmar; un secreto se rechaza y la oferta sigue abierta", async () => {
  const root = tmp();
  const { session, memory } = setup(root, async () => ({ fact: { key: "carpeta de facturas", value: "D:\\Facturas" }, rawInput: "", rawOutput: "" }));
  const reply = await session.message("acordate que mis facturas van en D:\\Facturas", "ui");
  assert.equal(reply.route, "memory");
  assert.equal(reply.pending?.kind, "memory");
  assert.deepEqual(memory.list(), [], "nada se guarda sin confirmar");
  const id = reply.pending?.id as string;

  const secret = session.resolvePending(id, { choice: "save", value: "sk-abcdefghijklmnopqrstuvwx" });
  assert.equal(secret?.ok, false);
  assert.equal(session.snapshot.pending.length, 1, "la oferta sigue abierta para corregirla");

  const saved = session.resolvePending(id, { choice: "save" });
  assert.equal(saved?.ok, true);
  assert.deepEqual(memory.list().map((f) => [f.key, f.value, f.origin]), [["carpeta de facturas", "D:\\Facturas", "explicit"]]);
  assert.equal(session.snapshot.pending.length, 0);
  assert.equal(session.resolvePending(id, { choice: "save" }), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test("sesión: sin generativo, «acordate que X es Y» usa la regla por código; un mensaje sin dato lo dice", async () => {
  const root = tmp();
  const { session } = setup(root);
  const reply = await session.message("acordate que el email del trabajo es ana@empresa.com", "telegram");
  assert.equal(reply.pending?.kind === "memory" ? reply.pending.value : null, "ana@empresa.com");
  const vague = await session.message("acordate que mañana", "telegram");
  assert.equal(vague.pending, undefined);
  assert.match(vague.reply ?? "", /No entendí/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("sesión: la frase de una rutina lanza la tarea con sus ítems; al cerrar, la tarea queda en el historial", async () => {
  const root = tmp();
  const { session, tasks, routines, history } = setup(root);
  routines.save({ name: "Modo trabajo", triggers: ["modo trabajo"], items: ["abrir VS Code", "silenciar notificaciones"] });
  const reply = await session.message("modo trabajo", "ui");
  assert.equal(reply.route, "new_task");
  await tasks.drain(5000);
  const plan = tasks.contextOf(reply.taskId as string)?.find("plan", {}) ?? [];
  assert.deepEqual(plan.map((i) => i.goal), ["abrir VS Code", "silenciar notificaciones"]);
  assert.match(session.snapshot.turns.find((t) => t.from === "root")?.text ?? "", /Rutina «Modo trabajo»/);
  assert.deepEqual(history.load().map((e) => e.request), ["modo trabajo"]);
  assert.equal(session.snapshot.pending.filter((o) => o.kind === "routine").length, 0, "una rutina no se ofrece como rutina nueva");
  fs.rmSync(root, { recursive: true, force: true });
});
