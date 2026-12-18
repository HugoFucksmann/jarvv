/**
 * Pruebas de rutas críticas del motor reactivo, `runCall`, `runStep`, `askUser`, `finalize` y recuperación no
 * cubiertas por `engine.test.ts`.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BUDGET } from "../src/core/budget.ts";
import type { EngineDeps } from "../src/core/contracts.ts";
import { create } from "../src/core/ctx/index.ts";
import { possibleEffectsOf } from "../src/core/ctx/derive.ts";
import type { TaskContext } from "../src/core/ctx/index.ts";
import { FAKE_DISK } from "./fixtures.ts";
import { LLMServiceUnavailableError } from "../src/core/models/transport.ts";
import { runTask } from "../src/core/engine/task/runTask.ts";
import { TaskRuntime } from "../src/core/engine/shared/runtime.ts";
import type { ToolProvider } from "../src/core/tools/provider.ts";
import { EMPTY_BLACKLIST } from "./fixtures.ts";
import { createRefVault, RefVaultError } from "../src/core/refs/refVault.ts";
import { toolResult } from "../src/core/tools/result.ts";
import type { ProviderCallResult, ProviderTool } from "../src/core/types/provider.ts";

const TIMING = { start: 0, end: 0, durationMs: 0 } as never;
const SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string" },
    paths: { type: "array", items: { type: "string" } },
    isUrl: { type: "boolean" },
    content: { type: "string" },
    mode: { type: "string" },
    command: { type: "string" },
  },
};
const tool = (name: string): ProviderTool => ({ name, description: name, inputSchema: SCHEMA });

/** Un `TaskRuntime` que aprueba toda confirmación pedida (los niveles de riesgo siempre están activos: rojo siempre pregunta al usuario). */
function approvingRuntime(): TaskRuntime {
  const runtime: TaskRuntime = new TaskRuntime({ onChange: (w) => w?.kind === "approval" && queueMicrotask(() => runtime.resolveApproval(w.request.id, true)) });
  return runtime;
}

function makeCtx(id: string, request: string) {
  let t = 1_700_000_000_000;
  return create.context(
    { id, request, mode: "reactive" },
    { now: () => (t += 100), summaryMax: 2500, argsStringMax: 2000, factValueMax: 500, jsonMaxDepth: 6 },
  );
}

test("reactivo: MAX_REOPENS = 2 detiene reaperturas infinitas provocadas por D5", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-reopen-"));
  try {
    let pendingCalls = 0;
    const ctx = makeCtx("task_reopen", "Crear carpeta y archivo en C:\\Users\\Ana");
    const fileTools = [tool("write_file")];
    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => fileTools,
      callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? server : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: fileTools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.1, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => {
          pendingCalls++;
          // Cada confirmación devuelve un texto sin dígitos que sameItem considera similar al cumplido ("Crear carpeta trabajo ...").
          const variants = [
            "Crear carpeta trabajo",
            "Crear carpeta trabajo nueva",
            "Crear carpeta trabajo ahora",
            "Crear carpeta trabajo final",
          ];
          return { pending: [variants[(pendingCalls - 1) % variants.length]], rawInput: "", rawOutput: "" };
        },
        generateArgumentsFromView: async () => ({
          args: { path: `C:\\Users\\Ana\\a${pendingCalls}.txt`, content: "ok", mode: "rewrite" },
          rawInput: "",
          rawOutput: "",
          timing: TIMING,
        }),
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Completado.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, new TaskRuntime(), deps);
    // 1 inicial + 2 reaperturas (reopens < 2) + 1 consulta final ya con reopens=2 que no reabre → 4 llamadas a pending, 3 pasos
    assert.equal(pendingCalls, 4);
    assert.equal(ctx.find("steps", { state: "completed" }).length, 3);
    assert.equal(ctx.task.state, "completed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reactivo: un solo ítem cierra no_alternatives al 2.º fallo y respuestas largas de askUser guardan ref + fact atómico", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-esc-"));
  try {
    let askCount = 0;
    let pendingN = 0;
    const ctx = makeCtx("task_esc", "Falla dos veces y pregunta al usuario (en C:\\Users\\Ana)");
    const fileTools = [tool("write_file")];
    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => fileTools,
      callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    let argN = 0;
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? server : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: fileTools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        // info_missing dispara askUser en el primer paso; luego args_invalid hasta cerrar en el 2.º fallo del ítem
        reviewArgs: async () =>
          askCount === 0
            ? { review: "info_missing", probabilities: { info_missing: 0.9 } as Record<string, number>, rawInput: "", rawOutput: "" }
            : { review: "args_invalid", probabilities: { args_invalid: 0.9 } as Record<string, number>, rawInput: "", rawOutput: "" },
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0, rawInput: "", rawOutput: "" }),
      },
      llm: {
        // Tras el fallo, la reescritura propone otra forma; el segundo fallo seguido (args_invalid) agota la racha del ítem.
        generateReplaceFromView: async () => ({ replace: ["Escribir algo con otra ruta"], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => {
          pendingN++;
          return { pending: [pendingN === 1 ? "Escribir algo" : "Escribir algo con otra ruta"], rawInput: "", rawOutput: "" };
        },
        generateArgumentsFromView: async () => ({
          args: { path: `C:\\Users\\Ana\\x${argN++}.txt`, content: "hola", mode: "rewrite" },
          rawInput: "",
          rawOutput: "",
          timing: TIMING,
        }),
        generateQuestion: async () => ({ question: "¿Qué escribo?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "No pude completarlo.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    const rt = new TaskRuntime({
      onChange: (w) => {
        if (w?.kind === "question") {
          askCount++;
          // Respuesta larga (> BUDGET.factValueMax = 500) → genera ref y setFact juntos
          rt.answer("Z".repeat(700), w.question.id);
        }
      },
    });
    await runTask(ctx, rt, deps);
    assert.equal(ctx.task.stopReason, "no_alternatives");
    assert.equal(ctx.task.state, "failed");
    assert.equal(ctx.find("steps", { state: "failed" }).length, 2, "un ítem único pasa de 3 a 2 intentos");
    assert.ok(ctx.find("refs", {}).length >= 1, "la respuesta larga del usuario creó una ref");
    assert.ok(Object.keys(ctx.snapshot().facts).some((k) => k.startsWith("answer_s1_")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("callRunner: raceCancel registra interrupted ante cancelación en vuelo y descarta rechazo tardío; RefVaultError y context overflow cierran unrecoverable; isLlmDown salta LLM 3", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-race-"));
  try {
    // 1) raceCancel con rechazo tardío mientras se cancela
    const ctxCancel = makeCtx("task_race", "Cancelar lectura de C:\\Users\\Ana\\a.txt");
    const rtCancel = new TaskRuntime();
    let rejectLate!: (err: Error) => void;
    const slowServer: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => [tool("read_file")],
      callTool: () =>
        new Promise<ProviderCallResult>((_resolve, reject) => {
          rejectLate = reject;
          setTimeout(() => rtCancel.cancel(), 10);
        }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const baseDeps = (srv: ToolProvider, vault: ReturnType<typeof createRefVault>, llm3Calls: number[]): EngineDeps => ({
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? srv : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? [tool("read_file")] : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_read", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: tool("read_file"), probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => ({ pending: ["Leer"], rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async () => ({ args: { path: "C:\\Users\\Ana\\a.txt" }, rawInput: "", rawOutput: "", timing: TIMING }),
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => {
          llm3Calls.push(1);
          return { response: "Final LLM3", rawInput: "", rawOutput: "" };
        },
      },
      vault,
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    });

    const llm3a: number[] = [];
    await runTask(ctxCancel, rtCancel, baseDeps(slowServer, createRefVault({ dir: path.join(dir, "refs1") }), llm3a));
    // Rechazo tardío no debe provocar UnhandledRejection
    rejectLate(new Error("error tardío post-cancelación"));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(ctxCancel.task.state, "cancelled");
    assert.equal(ctxCancel.find("calls", { status: "interrupted" }).length, 1);
    assert.equal(llm3a.length, 0, "cancelado usa fallback directo sin LLM 3");

    // 2) RefVaultError al guardar resultado truncado -> registra llamada sin ref + service_unavailable + unrecoverable + isLlmDown
    const bigServer: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => [tool("read_file")],
      callTool: async () => ({ content: [{ type: "text", text: "L".repeat(BUDGET.summaryMax + 1000) }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const brokenVault = {
      put: async () => {
        throw new RefVaultError("write_failed", "disco lleno simulado");
      },
      get: async () => null,
      deleteTask: async () => undefined,
    };
    const ctxVault = makeCtx("task_vault_fail", "Leer archivo muy largo C:\\Users\\Ana\\a.txt");
    await runTask(ctxVault, new TaskRuntime(), baseDeps(bigServer, brokenVault as never, []));
    assert.equal(ctxVault.task.stopReason, "unrecoverable");
    assert.equal(ctxVault.find("calls", { status: "ok" }).length, 1);
    assert.equal(ctxVault.find("calls", { status: "ok" })[0].ref, null);
    assert.equal(ctxVault.find("errors", { kind: "service_unavailable" }).length, 1);

    // 3) isLlmDown: falla LLM en generatePending → finalize salta LLM 3 (llm3Calls queda en 0)
    const llm3Down: number[] = [];
    const ctxLlmDown = makeCtx("task_llm_down", "LLM caído");
    const baseDown = baseDeps(bigServer, createRefVault({ dir: path.join(dir, "refs2") }), llm3Down);
    const downDeps: EngineDeps = {
      ...baseDown,
      llm: {
        ...baseDown.llm,
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => {
          throw new LLMServiceUnavailableError("Ollama apagado");
        },
      },
      modelUnavailablePauseMaxMs: () => 0,
    };
    await runTask(ctxLlmDown, new TaskRuntime(), downDeps);
    assert.equal(ctxLlmDown.task.stopReason, "unrecoverable");
    assert.equal(ctxLlmDown.result?.origin, "fallback");
    assert.equal(llm3Down.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("maxCallsPerStep: rerun bloqueado hasta escritura intermedia", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-rc21-"));
  try {
    const dispatched: string[] = [];
    const fileTools = [tool("write_file")];
    const termTools = [tool("run_command")];
    const srv = (name: string, tools: ProviderTool[]): ToolProvider => ({
      name,
      version: "t",
      listTools: async () => tools,
      callTool: async (t) => {
        dispatched.push(t);
        return { content: [{ type: "text", text: "ok" }] };
      },
      isConnected: () => true,
      reconnect: async () => undefined,
    });
    const ctx = makeCtx("task_rc21", "Correr pruebas, escribir cambio, volver a correr pruebas");
    let stepNum = 0;
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? srv(n, fileTools) : n === "jarvis_terminal" ? srv(n, termTools) : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : n === "jarvis_terminal" ? termTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async (inp) => ({
          action: "route",
          route: stepNum === 1 ? "files_write" : inp.routes.includes("terminal") ? "terminal" : inp.routes[0],
          probabilities: {},
          rawInput: "",
          rawOutput: "",
          shortcut: true,
        }),
        chooseTool: async (inp) => ({ action: "tool", tool: inp.tools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => {
          stepNum = 0;
          return {
            pending: ["Correr pruebas npm test", "Escribir cambio en nota.txt", "Correr pruebas npm test otra vez"],
            rawInput: "",
            rawOutput: "",
          };
        },
        generateArgumentsFromView: async (inp) => {
          if (inp.tool.name === "write_file") {
            stepNum = 2;
            return { args: { path: "C:\\Users\\Ana\\nota.txt", content: "cambio", mode: "rewrite" }, rawInput: "", rawOutput: "", timing: TIMING };
          }
          stepNum++;
          return { args: { command: "npm test" }, rawInput: "", rawOutput: "", timing: TIMING };
        },
        generateQuestion: async () => ({ question: "¿Algún detalle más?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Hecho.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, approvingRuntime(), deps);
    assert.deepEqual(dispatched, ["run_command", "write_file", "run_command"]);
    assert.equal(ctx.task.state, "completed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stepLoop: maxCallsPerStep pregunta al usuario antes de fallar (askFirst) y una ruta sale de las opciones de D1 solo cuando la escalera llega a R3", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-limits-"));
  try {
    // 1) Los rechazos de la verificación (not_accomplished) se reintentan en la misma ruta (R1, R2) sin consultar a D1; agotada, R3 la saca de las opciones de D1.
    const seenRoutes: string[][] = [];
    let askTriggered = 0;
    let callN = 0;
    const fileTools = [tool("list_folder")];
    const termTools = [tool("run_command")];
    const srv = (name: string, tools: ProviderTool[]): ToolProvider => ({
      name,
      version: "t",
      listTools: async () => tools,
      callTool: async (t) => ({ content: [{ type: "text", text: `${t} ok ${callN}` }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    });
    const ctx = makeCtx("task_exhaust", "Listar archivos de C:\\Users\\Ana");
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? srv(n, fileTools) : n === "jarvis_terminal" ? srv(n, termTools) : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : n === "jarvis_terminal" ? termTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async (inp) => {
          seenRoutes.push([...inp.routes]);
          return { action: "route", route: inp.routes[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true };
        },
        chooseTool: async (inp) => ({ action: "tool", tool: inp.tools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        // ok=0.95 cumple=0.1 -> not_accomplished
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.1 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => ({ pending: ["Obtener listado"], rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async (inp) => {
          const i = callN++;
          return inp.tool.name === "run_command"
            ? { args: { command: `dir C:\\Users\\Ana\\sub${i}` }, rawInput: "", rawOutput: "", timing: TIMING }
            : { args: { path: i === 0 ? "C:\\Users\\Ana" : `C:\\Users\\Ana` + (i % 2 === 0 ? "" : "") }, rawInput: "", rawOutput: "", timing: TIMING };
        },
        generateQuestion: async () => ({ question: "¿Qué carpeta querés exactamente?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "No alcanzó.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };

    await runTask(ctx, new TaskRuntime(), deps);
    assert.ok(seenRoutes.length > 1);
    assert.ok(seenRoutes[0].includes("files_read") && seenRoutes[0].includes("terminal"), "el primer intento de cada paso ve todas las rutas");
    const firstStepCalls = ctx.find("calls", { stepId: ctx.find("steps", {})[0].id });
    const routesOfStep = [...new Set(firstStepCalls.map((c) => c.route))];
    assert.ok(routesOfStep.length >= 2, "agotada la primera ruta, el paso probó otra (R3)");
    assert.ok(seenRoutes.some((r) => !r.includes(routesOfStep[0])), "la ruta agotada no se le volvió a ofrecer a D1 en ese paso");

    // 2) maxCallsPerStep (6) con askFirst=true: 6 ejecuciones que quedan esperando entrada no cuentan como rechazadas -> runStep pregunta al usuario y luego falla con call_cap
    const ctxCap = makeCtx("task_call_cap", "Ejecutar proceso interactivo");
    const waitingText = "status: waiting_input · pid: 4321";
    const waitingResult = toolResult({ text: waitingText, raw: waitingText, data: { state: "waiting_input", pid: 4321, exitCode: null, prompt: "¿Continuar?", durationMs: 1 } });
    const capTerminal: ToolProvider = {
      name: "jarvis_terminal",
      version: "t",
      listTools: async () => termTools,
      callTool: async () => waitingResult,
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const { runStep } = await import("../src/core/engine/task/stepLoop.ts");
    const { createEngineEnv } = await import("../src/core/engine/shared/env.ts");
    const questions: string[] = [];
    const rtCap = new TaskRuntime({
      onChange: (w) => {
        if (w?.kind === "approval") rtCap.resolveApproval(w.request.id, true);
        if (w?.kind === "question") {
          questions.push(w.question.question);
          rtCap.answer("continuar con opción A", w.question.id);
        }
      },
    });
    let capArgs = 0;
    const capDeps: EngineDeps = {
      ...deps,
      registry: {
        ...deps.registry,
        getProvider: (n) => (n === "jarvis_terminal" ? capTerminal : undefined),
        getDiscoveredTools: async (n) => (n === "jarvis_terminal" ? termTools : []),
      },
      llm: {
        ...deps.llm,
        generateArgumentsFromView: async () => ({ args: { command: `Write-Output "paso_${capArgs++}"` }, rawInput: "", rawOutput: "", timing: TIMING }),
        generateQuestion: async () => {
          askTriggered++;
          return { question: "¿Qué opción elijo?", rawInput: "", rawOutput: "" };
        },
      },
    };
    const capOutcome = await runStep(createEngineEnv(ctxCap, rtCap, capDeps), "Instalar");
    assert.deepEqual(capOutcome, { kind: "failed", cause: "call_cap" });
    const capStep = ctxCap.find("steps", {})[0];
    assert.equal(capStep.state, "failed");
    assert.equal(ctxCap.find("calls", { stepId: capStep.id }).filter((c) => c.status === "waiting_input").length, BUDGET.maxCallsPerStep);
    assert.equal(askTriggered, 1, "se le pregunta al usuario una sola vez antes de fallar por el tope");
    assert.ok(questions.includes("¿Qué opción elijo?"));
    assert.ok(Object.values(ctxCap.snapshot().facts).some((f) => f.value === "¿Qué opción elijo? -> continuar con opción A"));

    // 3) finalize con forFinal desbordado (ContextOverflowError -> fallback sin llamar a LLM 3).
    let llm3Called = 0;
    let writeN = 0;
    const bigSrv: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => [tool("write_file")],
      callTool: async () => ({ content: [{ type: "text", text: "W".repeat(2400) }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const ctxFinOver = makeCtx("task_fin_overflow", "Crear 9 archivos grandes en C:\\Users\\Ana");
    const items = Array.from({ length: 9 }, (_, i) => `Crear archivo número_${i}`);
    const depsFinOver: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? bigSrv : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? [tool("write_file")] : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: tool("write_file"), probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => ({ pending: items, rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async () => ({
          args: { path: `C:\\Users\\Ana\\over_${writeN++}.txt`, content: "ok", mode: "rewrite" },
          rawInput: "",
          rawOutput: "",
          timing: TIMING,
        }),
        generateQuestion: async () => ({ question: "¿Sigo?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => {
          llm3Called++;
          return { response: "No debería llamarse", rawInput: "", rawOutput: "" };
        },
      },
      vault: createRefVault({ dir: path.join(dir, "refs2") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctxFinOver, new TaskRuntime(), depsFinOver);
    assert.equal(ctxFinOver.task.state, "completed");
    assert.equal(ctxFinOver.result?.origin, "fallback");
    assert.equal(llm3Called, 0, "si forFinal desborda la reserva, finalize usa fallback directo sin LLM 3");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reactivo: si pending tras un fallo devuelve solo un ítem ya cumplido, no cierra completed (cierra partial no_alternatives)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-empty-fail-"));
  try {
    let pendingCall = 0;
    const ctx = makeCtx("task_empty_after_fail", "Escribir primero y luego leer imposible en C:\\Users\\Ana");
    const fileTools = ["edit_file", "write_file"].map(tool);
    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => fileTools,
      // Lo imposible falla con cualquier herramienta (la escalera prueba otra en R2): el error depende de la ruta, no de la herramienta.
      callTool: async (_t, args) => (String(args.path).endsWith("imposible.txt") ? { content: [{ type: "text", text: "error" }], isError: true } : { content: [{ type: "text", text: "ok" }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? server : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async (inp) => ({
          action: "tool",
          tool: inp.tools.find((t) => t.name === (inp.step?.includes("Escribir") ? "write_file" : "edit_file")) ?? inp.tools[0],
          probabilities: {},
          rawInput: "",
          rawOutput: "",
          shortcut: true,
        }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => {
          pendingCall++;
          if (pendingCall === 1) return { pending: ["Escribir primero", "Leer imposible"], rawInput: "", rawOutput: "" };
          // Tras fallar "Leer imposible", el modelo devuelve únicamente el ítem ya cumplido "Escribir primero".
          return { pending: ["Escribir primero"], rawInput: "", rawOutput: "" };
        },
        generateArgumentsFromView: async (inp) =>
          // La vista de argumentos lleva la instrucción del paso: el paso imposible apunta a imposible.txt con cualquier herramienta.
          !inp.view.includes("Leer imposible")
            ? { args: { path: "C:\\Users\\Ana\\primero.txt", content: "ok", mode: "rewrite" }, rawInput: "", rawOutput: "", timing: TIMING }
            : { args: { path: "C:\\Users\\Ana\\imposible.txt", content: "x", mode: "rewrite" }, rawInput: "", rawOutput: "", timing: TIMING },
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Parcial.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, new TaskRuntime(), deps);
    assert.equal(ctx.task.stopReason, "no_alternatives");
    assert.equal(ctx.task.state, "partial");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Ocho ítems que fallan una vez cada uno. Con `recovers` el modelo de pendientes reescribe cada ítem fallido en uno que sale bien (el progreso reinicia la racha);
 * sin él, reescribe cada uno en otro texto que también falla (la racha crece hasta el tope).
 */
async function escalationScenario(recovers: boolean): Promise<TaskContext> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-esc6-"));
  try {
    const fileTools = [tool("read_file")];
    let stepIdx = 0;
    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => fileTools,
      callTool: async (_t, a) => {
        const fail = String(a.path).includes("fail_");
        return { content: [{ type: "text", text: fail ? "error" : "ok" }], ...(fail ? { isError: true } : {}) };
      },
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const items = Array.from({ length: 8 }, (_, i) => `Leer C:\\Users\\Ana\\fail_${i}.txt`);
    let pendingN = 0;
    const ctx = makeCtx(recovers ? "task_esc_recovers" : "task_esc_streak", "Ocho pasos donde cada ítem falla una vez y se reescribe");
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? server : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async (inp) => ({ action: "route", route: (inp.step ?? "").includes("segundo") ? "files_write" : "files_read", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: fileTools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
      },
      llm: {
        // Cada reescritura propone un texto distinto: si `recovers`, uno que se puede leer.
        generateReplaceFromView: async () => ({ replace: [recovers ? `Leer C:\\Users\\Ana\\ok_${stepIdx++}.txt` : `Leer C:\\Users\\Ana\\fail_${100 + stepIdx++}.txt`], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => {
          pendingN++;
          if (pendingN === 1) return { pending: items, rawInput: "", rawOutput: "" };
          return { pending: [recovers ? `Leer C:\\Users\\Ana\\ok_${stepIdx++}.txt` : `Leer C:\\Users\\Ana\\fail_${100 + stepIdx++}.txt`], rawInput: "", rawOutput: "" };
        },
        generateArgumentsFromView: async () => {
          const instr = ctx.current().step?.instruction ?? "";
          const match = instr.match(/C:\\Users\\Ana\\(?:fail|ok)_\d+\.txt/);
          return {
            args: { path: match ? match[0] : "C:\\Users\\Ana\\fail_0.txt" },
            rawInput: "",
            rawOutput: "",
            timing: TIMING,
          };
        },
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Parcial.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, new TaskRuntime(), deps);
    return ctx;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("reactivo: los fallos NO se acumulan entre ítems que se recuperan: 8 pasos fallidos en total (uno por ítem) y la tarea termina completed", async () => {
  const ctx = await escalationScenario(true);
  assert.equal(ctx.task.state, "completed");
  assert.equal(ctx.task.stopReason, null);
  assert.equal(ctx.find("steps", { state: "failed" }).length, 8, "ocho fallos sueltos, más que maxEscalations = 6, y no cierran la tarea");
  assert.equal(ctx.consecutiveFailures(), 0, "cada ítem reescrito terminó bien y reinició la racha");
});

test("reactivo: una racha de pasos fallidos SEGUIDOS corta recién al 7.º (maxEscalations = 6), aunque cada reescritura sea un texto distinto", async () => {
  const ctx = await escalationScenario(false);
  assert.equal(BUDGET.maxEscalations, 6);
  assert.equal(ctx.task.stopReason, "no_alternatives");
  assert.equal(ctx.task.state, "failed", "sin efectos ni llamadas aprobadas");
  assert.equal(ctx.find("steps", { state: "failed" }).length, 7, "permite hasta 6 fallos seguidos y corta al 7.º");
  assert.equal(ctx.consecutiveFailures(), 7);
});


/** Un ítem `gather` con una web_search `found`: se verifica extrayendo el hallazgo (`finding`), no con Decisión 4. */
async function runWebFound(finding: string | null): Promise<{ verifyCalls: number; ctx: ReturnType<typeof makeCtx> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-webfound-"));
  try {
    let verifyCalls = 0;
    let pendingN = 0;
    const ctx = makeCtx("task_webfound", "Busca opciones de hospedaje en Mendoza");
    const webTools = [{ name: "web_search", description: "web_search", inputSchema: { type: "object", properties: { need: { type: "string" } } } } as ProviderTool];
    const server: ToolProvider = {
      name: "jarvis_web",
      version: "t",
      listTools: async () => webTools,
      callTool: async () => ({ content: [{ type: "text", text: "status: found · 3 passages from 3 sources\n[1] Hoteles en Mendoza desde $18.565" }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n === "jarvis_web" ? server : undefined),
        getDiscoveredTools: async (n) => (n === "jarvis_web" ? webTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "web", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: webTools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        classifyItems: async (input) => ({ gather: input.items.map(() => 1), rawInput: "", rawOutput: "" }),
        // Si se la consultara, rechazaría (cumple 0,1): el paso solo completa si lo resolvió el hallazgo.
        verifyResult: async () => {
          verifyCalls++;
          return { answers: { ok: 0.9, cumple: 0.1 }, rawInput: "", rawOutput: "" };
        },
        checkCompletion: async () => ({ requestComplete: 1, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => ({ pending: ++pendingN === 1 ? ["Buscar opciones de hospedaje en Mendoza"] : [], rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async () => ({ args: { need: "Opciones de hospedaje en Mendoza, Argentina" }, rawInput: "", rawOutput: "", timing: TIMING }),
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
        extractFinding: async () => ({ finding, rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\Users\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, new TaskRuntime(), deps);
    return { verifyCalls, ctx };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("hallazgo: la web_search `found` de un ítem gather se aprueba extrayendo la respuesta, sin Decisión 4, y queda como hecho", async () => {
  const { verifyCalls, ctx } = await runWebFound("Hoteles en Mendoza desde $18.565");
  assert.equal(verifyCalls, 0, "la verificó el hallazgo");
  assert.equal(ctx.find("calls", {})[0]?.verdict, "approved");
  const item = ctx.find("plan", {})[0];
  assert.equal(item?.kind, "gather");
  assert.equal(ctx.snapshot().facts[`finding_${item?.id}`]?.value, "Hoteles en Mendoza desde $18.565");
  assert.equal(ctx.task.state, "completed");
});

test("hallazgo: sin respuesta en los datos, o con un valor que no está en ellos, la lectura se rechaza con no_finding", async () => {
  for (const finding of [null, "Hoteles en Mendoza desde $25.000"]) {
    const { verifyCalls, ctx } = await runWebFound(finding);
    const first = ctx.find("calls", {})[0];
    assert.equal(verifyCalls, 0);
    assert.equal(first?.verdict, "rejected", String(finding));
    assert.equal(first?.reason, "no_finding", String(finding));
    assert.equal(Object.keys(ctx.snapshot().facts).some((k) => k.startsWith("finding_")), false);
  }
});



test("alias con subruta: `desktop/Archivos/Documentos` se expande a la ruta real antes del Guard y se ejecuta (antes el Guard lo negaba como ruta del proyecto)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-aliasflow-"));
  try {
    let pendingN = 0;
    const received: Array<Record<string, unknown>> = [];
    const ctx = makeCtx("task_aliasflow", "Crea la carpeta Archivos/Documentos en el escritorio");
    const fileTools = [tool("create_folder")];
    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => fileTools,
      callTool: async (_name, args) => {
        received.push(args);
        return { content: [{ type: "text", text: "status: ok · created folder" }] };
      },
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? server : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? fileTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: fileTools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 1, rawInput: "", rawOutput: "" }),
        // El pedido nombra la carpeta con palabras («en el escritorio», «en mis documentos»): eso lo decide el modelo (`place_named`), no una lista de palabras.
        placeNamed: async () => ({ named: 0.95, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => ({ pending: ++pendingN === 1 ? ["Crear la carpeta Archivos/Documentos en el escritorio"] : [], rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async () => ({ args: { path: "desktop/Archivos/Documentos" }, rawInput: "", rawOutput: "", timing: TIMING }),
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      // El proyecto es protegido y las rutas relativas se resuelven contra él: sin expandir el alias, `desktop/...` caía acá.
      guardScope: { protectedDirs: [process.cwd()], relativeBases: [process.cwd()] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:/Users/Ana", desktop: "C:/Users/Ana/Desktop" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, new TaskRuntime(), deps);
    assert.equal(received.length, 1, "la herramienta recibió la llamada");
    assert.equal(String(received[0].path).replaceAll("\\", "/"), "C:/Users/Ana/Desktop/Archivos/Documentos", "con la ruta real, no con el alias");
    assert.equal(ctx.find("calls", {})[0]?.status, "ok");
    assert.equal(ctx.task.state, "completed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("una escritura que no halló la carpeta (`not_found`) se rechaza sin consultar al modelo de verificación y no cuenta como posible cambio", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-wnf-"));
  try {
    let verifyCalls = 0;
    let argN = 0;
    const ctx = makeCtx("task_wnf", "Crea la carpeta Informes/2026 en mis documentos");
    const writeTools = [tool("create_folder")];
    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => writeTools,
      callTool: async () =>
        toolResult({
          text: "Parent folder does not exist: 'C:/Users/Ana/Documents/Informes'.",
          raw: "Parent folder does not exist: 'C:/Users/Ana/Documents/Informes'.",
          data: { state: "error", reason: "not_found" },
          isError: true,
        }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n.startsWith("jarvis_files_") ? server : undefined),
        getDiscoveredTools: async (n) => (n.startsWith("jarvis_files_") ? writeTools : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: writeTools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => {
          verifyCalls++;
          return { answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" };
        },
        checkCompletion: async () => ({ requestComplete: 0, rawInput: "", rawOutput: "" }),
        // El pedido nombra la carpeta con palabras («en el escritorio», «en mis documentos»): eso lo decide el modelo (`place_named`), no una lista de palabras.
        placeNamed: async () => ({ named: 0.95, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async () => ({ pending: ["Crear la carpeta Informes/2026"], rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async () => ({ args: { path: `C:/Users/Ana/Documents/Informes/${argN++}` }, rawInput: "", rawOutput: "", timing: TIMING }),
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "No pude.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:/Users/Ana", documents: "C:/Users/Ana/Documents" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, new TaskRuntime(), deps);
    const calls = ctx.find("calls", {});
    assert.ok(calls.length > 0);
    assert.equal(calls[0].status, "not_found");
    assert.equal(calls[0].verdict, "rejected");
    assert.equal(calls[0].reason, "no_usable_data");
    assert.equal(verifyCalls, 0, "el rechazo es determinista: el modelo no se consulta");
    assert.equal(possibleEffectsOf(calls).length, 0, "no se escribió nada: no es un posible cambio");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
