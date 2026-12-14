/** TaskManager: ciclo de una tarea y cierre ordenado (`drain`): la traza queda escrita y una tarea colgada no demora el apagado más que el plazo. */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { JarvisConfig } from "../src/core/config/schema.ts";
import type { EngineLLM } from "../src/core/contracts.ts";
import type { EngineServices } from "../src/core/engine/shared/services.ts";
import { EMPTY_BLACKLIST } from "./fixtures.ts";
import { createRefVault } from "../src/core/refs/refVault.ts";
import { SessionManager } from "../src/core/session/session.ts";
import { TaskManager } from "../src/core/tasks/manager.ts";

function manager(root: string, pending: EngineLLM["generatePendingFromView"], extraDecision: object = {}): TaskManager {
  const getConfig = (): JarvisConfig => ({ traceEnabled: true, traceDir: path.join(root, "traces"), qwenModel: "q", decisionModel: "d", autoMode: false }) as JarvisConfig;
  const services: EngineServices = {
    vault: createRefVault({ dir: path.join(root, "refs") }),
    guardScope: { protectedDirs: [], relativeBases: [root] },
    blacklist: EMPTY_BLACKLIST,
    environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
    autoMode: () => false,
  };
  const llm: EngineLLM = {
    generateArgumentsFromView: async () => {
      throw new Error("no se usa");
    },
    generateQuestion: async () => {
      throw new Error("no se usa");
    },
    generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
    generatePendingFromView: pending,
    generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
  };
  const discovery = { getProvider: () => undefined, getDiscoveredTools: async () => [], getUnavailableServers: () => ({}), validateToolExists: async () => false };
  const decision = {
    ...extraDecision,
    chooseRoute: async () => {
      throw new Error("no se usa");
    },
    chooseTool: async () => {
      throw new Error("no se usa");
    },
    reviewArgs: async () => {
      throw new Error("no se usa");
    },
    verifyResult: async () => {
      throw new Error("no se usa");
    },
    checkCompletion: async () => {
      throw new Error("no se usa");
    },
  };
  return new TaskManager({ decision, registry: discovery, llm }, getConfig, services);
}

test("una tarea sin nada que hacer se completa; drain espera a que su traza quede en disco", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-"));
  const tasks = manager(root, async () => ({ pending: [], rawInput: "", rawOutput: "" }));
  const dto = tasks.start("no hay nada que hacer", "reactive");
  assert.equal(dto.task.state, "running");
  assert.deepEqual(tasks.taskIds(), [dto.task.id]);

  await tasks.drain(3000);
  assert.notEqual(tasks.get(dto.task.id)?.task.state, "running");
  const traces = path.join(root, "traces");
  const folders = fs.readdirSync(traces).filter((n) => n !== "index.jsonl");
  assert.equal(folders.length, 1, "la traza se escribió antes de que drain devolviera");
  assert.ok(folders[0].endsWith(dto.task.id));
  fs.rmSync(root, { recursive: true, force: true });
});

test("drain sin tareas en curso devuelve al instante", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-"));
  const tasks = manager(root, async () => ({ pending: [], rawInput: "", rawOutput: "" }));
  const t0 = Date.now();
  await tasks.drain(5000);
  assert.ok(Date.now() - t0 < 500);
  fs.rmSync(root, { recursive: true, force: true });
});

test("drain no espera más que el plazo a una tarea colgada, aunque se la cancele", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-"));
  const tasks = manager(root, () => new Promise(() => undefined));
  const dto = tasks.start("se cuelga", "reactive");
  // Deja que la tarea llegue a la consulta colgada: la primera espera (D0) cede el turno y una cancelación inmediata cerraría la tarea antes de colgarse.
  await new Promise((resolve) => setTimeout(resolve, 20));
  tasks.cancelAll();
  const t0 = Date.now();
  await tasks.drain(300);
  const waited = Date.now() - t0;
  assert.ok(waited >= 250 && waited < 2000, `esperó ${waited} ms`);
  assert.equal(tasks.get(dto.task.id)?.task.state, "running", "la tarea colgada sigue sin cerrar: el plazo manda");
  fs.rmSync(root, { recursive: true, force: true });
});

test("cancel y las decisiones sobre tareas o esperas inexistentes devuelven el código esperado", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-"));
  const tasks = manager(root, async () => ({ pending: [], rawInput: "", rawOutput: "" }));
  assert.equal(tasks.cancel("task_inexistente"), "unknown_task");
  assert.equal(tasks.approveCall("task_inexistente", "w1"), "unknown_task");
  const dto = tasks.start("x", "reactive");
  await tasks.drain(3000);
  assert.equal(tasks.approveCall(dto.task.id, "w1"), "not_waiting");
  assert.equal(tasks.answer(dto.task.id, "algo"), "not_waiting");
  fs.rmSync(root, { recursive: true, force: true });
});

test("hilo: una tarea completada con respuesta del modelo queda como tarea anterior de la siguiente; una cancelada o con respaldo, no", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-"));
  const seen: unknown[] = [];
  const tasks = manager(root, async () => ({ pending: [], rawInput: "", rawOutput: "" }), {
    continuation: async (input: { previous: unknown }) => {
      seen.push(input.previous);
      return { follows: 0, rawInput: "", rawOutput: "" };
    },
  });
  // El hilo lo arma la sesión (doc 05): el TaskManager solo recibe la tarea anterior que la sesión le pasa.
  const session = new SessionManager({ tasks, decision: {}, llm: { generateFinalFromView: async () => ({ response: "", rawInput: "", rawOutput: "" }) }, dir: null });
  await session.message("primera tarea", "api");
  await tasks.drain(3000);
  assert.equal(seen.length, 0, "la primera tarea no tiene tarea anterior");
  await session.message("segunda tarea", "api");
  await tasks.drain(3000);
  assert.deepEqual(seen, [{ request: "primera tarea", answer: "Listo." }], "la segunda ve la primera, con su respuesta");
  fs.rmSync(root, { recursive: true, force: true });
});

test("si falla la escritura del log, la tarea no queda abierta: cierra `unrecoverable` con respuesta de respaldo y libera su cupo", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-log-"));
  // Antes de la primera escritura del motor, el archivo del log pasa a ser una carpeta: `appendLogRecordSync` falla (EISDIR) como lo haría un disco lleno.
  let sabotaged = false;
  const tasks = manager(root, async () => {
    const dir = path.join(root, "tasks");
    if (!sabotaged) {
      sabotaged = true;
      for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
        fs.rmSync(path.join(dir, name));
        fs.mkdirSync(path.join(dir, name));
      }
    }
    return { pending: [], rawInput: "", rawOutput: "" };
  });
  const dto = tasks.start("no hay nada que hacer", "reactive");
  await tasks.drain(5000);

  const task = tasks.get(dto.task.id);
  assert.equal(task?.task.state, "failed", "no queda `running`");
  assert.equal(task?.task.stopReason, "unrecoverable");
  assert.equal(task?.result?.origin, "fallback", "respuesta de respaldo, sin modelo");
  assert.equal(tasks.activeCount(), 0, "no ocupa un cupo de tareas activas");
});

test("si la tarea falla por un defecto y además el log no se puede escribir, el cierre se reintenta en memoria (el primer intento apaga el escritor)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-tm-log2-"));
  const tasks = manager(root, async () => {
    const dir = path.join(root, "tasks");
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
      fs.rmSync(path.join(dir, name));
      fs.mkdirSync(path.join(dir, name));
    }
    throw new Error("defecto de programación (prueba)"); // antes de cualquier escritura del motor: el primer fallo del log ocurre al cerrar
  });
  const dto = tasks.start("no hay nada que hacer", "reactive");
  await tasks.drain(5000);

  const task = tasks.get(dto.task.id);
  assert.equal(task?.task.state, "failed");
  assert.equal(task?.task.stopReason, "unrecoverable");
  assert.equal(task?.result?.origin, "fallback");
  assert.equal(tasks.activeCount(), 0);
});
