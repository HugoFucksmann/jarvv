/**
 * Pregunta de atasco: un paso que falla por `repeat_blocked` o `call_cap` sin que el usuario haya intervenido pausa la tarea una vez y le pregunta cómo seguir.
 *
 * Cubre las piezas (`stuckQuestion`, `answeredSinceLastCall`, `isStall`, `ReactiveList` con respuesta del usuario) y el flujo completo con `runTask`: la pregunta sale una sola
 * vez por tarea, con el origen `engine`, y su respuesta no cierra la tarea.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BUDGET } from "../src/core/budget.ts";
import type { EngineDeps } from "../src/core/contracts.ts";
import { create } from "../src/core/ctx/index.ts";
import type { TaskContext } from "../src/core/ctx/index.ts";
import { answeredSinceLastCall, stalledOnMissingInfo, stuckQuestion } from "../src/core/engine/ask.ts";
import { isStall } from "../src/core/engine/limits.ts";
import { ReactiveList } from "../src/core/engine/reactiveList.ts";
import { runTask } from "../src/core/engine/runTask.ts";
import { TaskRuntime } from "../src/core/engine/runtime.ts";
import type { IMCPServer } from "../src/core/mcp/types.ts";
import { EMPTY_BLACKLIST } from "../src/core/policy/blacklist.ts";
import { createRefVault } from "../src/core/refs/refVault.ts";
import type { QuestionSource } from "../src/core/types/waiting.ts";
import type { MCPTool } from "../src/core/types.ts";
import { FAKE_DISK } from "./fixtures.ts";

const TIMING = { start: 0, end: 0, durationMs: 0 } as never;

function makeCtx(id: string, request: string): TaskContext {
  let t = 1_700_000_000_000;
  return create.context({ id, request, mode: "reactive" }, { now: () => (t += 100), summaryMax: 2500, argsStringMax: 2000, factValueMax: 500, feedbackMax: 1500, jsonMaxDepth: 6 });
}

/** Agrega un paso y las llamadas indicadas; devuelve el id del paso. */
function stepWith(ctx: TaskContext, instruction: string, calls: readonly { status: "info_missing" | "loop_blocked" | "args_invalid"; summary: string | null }[]): string {
  for (const open of ctx.find("steps", { state: "running" })) ctx.apply({ op: "update", target: open.id, value: { state: "failed" } });
  const stepId = ctx.apply({ op: "add", target: "steps", value: { planId: null, instruction, route: null, expected: null } }).ids[0];
  for (const [i, c] of calls.entries()) {
    ctx.apply({ op: "add", target: "calls", value: { stepId, route: "files_write", tool: "edit_file", kind: "write", args: {}, sig: `S${i}`, status: c.status, summary: c.summary, ref: null } });
  }
  return stepId;
}

// ───────────────────────── Piezas ─────────────────────────

test("isStall: solo repeat_blocked y call_cap son atascos; el resto trae información para reescribir o es una decisión del usuario o de la política", () => {
  assert.equal(isStall("repeat_blocked"), true);
  assert.equal(isStall("call_cap"), true);
  for (const cause of ["review_rejected", "verify_rejected", "tool_failed", "user_rejected", "denied", "no_tools"] as const) assert.equal(isStall(cause), false, cause);
});

test("stuckQuestion: dice qué se intentaba, cuántos intentos hubo y el último motivo conocido (una loop_blocked no lo tiene)", () => {
  const ctx = makeCtx("t_q", "editar un pdf");
  const stepId = stepWith(ctx, "Editar el PDF", [
    { status: "info_missing", summary: "The argument 'oldText' is empty." },
    { status: "loop_blocked", summary: null },
  ]);
  const text = stuckQuestion("Editar el PDF", ctx.find("calls", { stepId }));
  assert.match(text, /«Editar el PDF»/);
  assert.match(text, /2 intentos/);
  assert.match(text, /edit_file/);
  assert.match(text, /oldText/);
  assert.match(text, /cancelá la tarea/);
});

test("stalledOnMissingInfo: solo si la última llamada del paso que no fue una repetición bloqueada quedó info_missing", () => {
  const ctx = makeCtx("t_m", "x");
  const missing = stepWith(ctx, "Editar", [{ status: "info_missing", summary: "falta" }, { status: "loop_blocked", summary: null }, { status: "loop_blocked", summary: null }]);
  assert.equal(stalledOnMissingInfo(ctx, missing), true);
  const invalid = stepWith(ctx, "Editar otra vez", [{ status: "info_missing", summary: "falta" }, { status: "args_invalid", summary: "mal" }, { status: "loop_blocked", summary: null }]);
  assert.equal(stalledOnMissingInfo(ctx, invalid), false, "lo último informativo no es un dato que falta");
  const none = stepWith(ctx, "Nada", []);
  assert.equal(stalledOnMissingInfo(ctx, none), false);
});

test("answeredSinceLastCall: solo si el usuario respondió después de la última llamada del paso", () => {
  const ctx = makeCtx("t_a", "x");
  const stepId = stepWith(ctx, "Paso", [{ status: "info_missing", summary: "falta" }]);
  assert.equal(answeredSinceLastCall(ctx, stepId), false, "sin respuestas");
  ctx.apply({ op: "set", target: `facts.answer_${stepId}_1`, value: { value: "¿Qué? -> eso", stepId } });
  assert.equal(answeredSinceLastCall(ctx, stepId), true, "respondió tras la última llamada");
  ctx.apply({ op: "add", target: "calls", value: { stepId, route: "files_write", tool: "edit_file", kind: "write", args: {}, sig: "S9", status: "info_missing", summary: "falta", ref: null } });
  assert.equal(answeredSinceLastCall(ctx, stepId), false, "hubo una llamada posterior a la respuesta");
});

test("ReactiveList: tras una respuesta del usuario, repetir el ítem tal cual es un reintento (una vez) y no gasta el reintento por error de la herramienta", () => {
  const list = new ReactiveList();
  list.seed(["Editar el PDF"]);
  list.failHead("repeat_blocked");
  assert.equal(list.applyModelList(["Editar el PDF"], false), "identical_rewrite", "sin respuesta del usuario, la causa no admite reintento idéntico");

  const answered = new ReactiveList();
  answered.seed(["Editar el PDF"]);
  answered.failHead("repeat_blocked", true);
  assert.equal(answered.applyModelList(["Editar el PDF"], false), "identical_retry");
  answered.failHead("repeat_blocked");
  assert.equal(answered.applyModelList(["Editar el PDF"], false), "identical_rewrite", "la respuesta se consumió");

  const mixed = new ReactiveList();
  mixed.seed(["Leer el archivo"]);
  mixed.failHead("repeat_blocked", true);
  assert.equal(mixed.applyModelList(["Leer el archivo"], false), "identical_retry");
  mixed.failHead("tool_failed");
  assert.equal(mixed.applyModelList(["Leer el archivo"], false), "identical_retry", "el reintento por respuesta no gastó el de tool_failed");
});

// ───────────────────────── Flujo completo ─────────────────────────

/**
 * Una tarea reactiva de una acción cuyo generador de argumentos produce siempre la misma llamada, que el pre-chequeo rechaza antes de despacharse (`oldText` vacío →
 * `info_missing`): como en la traza que motivó el cambio. `answers` dice cómo responde el usuario a cada pregunta.
 */
async function stuckScenario(answerTo: (source: QuestionSource, n: number) => string | null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-stuck-"));
  try {
    const sources: QuestionSource[] = [];
    const rt: TaskRuntime = new TaskRuntime({
      onChange: (w) => {
        if (w?.kind !== "question") return;
        sources.push(w.question.source);
        const answer = answerTo(w.question.source, sources.length);
        queueMicrotask(() => (answer === null ? rt.cancel() : rt.answer(answer, w.question.id)));
      },
    });
    const editFile: MCPTool = { name: "edit_file", description: "edit", inputSchema: { type: "object", properties: { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } } } };
    const srv: IMCPServer = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => [editFile],
      callTool: async () => ({ content: [{ type: "text", text: "no debería despacharse" }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    let generated = 0;
    const ctx = makeCtx("task_stuck", "Editar C:\\Users\\Ana\\notas.txt");
    const deps: EngineDeps = {
      discovery: {
        getServer: (n) => (n === "jarvis_files_write" ? srv : undefined),
        getDiscoveredTools: async (n) => (n === "jarvis_files_write" ? [editFile] : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async () => ({ action: "tool", tool: editFile, probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0, rawInput: "", rawOutput: "" }),
        firstQuery: async () => ({ kind: "single", probabilities: {}, multi: 0, rawInput: "", rawOutput: "" }),
      },
      llm: {
        generatePendingFromView: async () => ({ pending: ["Editar C:\\Users\\Ana\\notas.txt"], rawInput: "", rawOutput: "" }),
        generateArgumentsFromView: async () => {
          generated++;
          return { args: { path: "C:\\Users\\Ana\\notas.txt", oldText: "", newText: "" }, rawInput: "", rawOutput: "", timing: TIMING };
        },
        generatePlanFromView: async () => {
          throw new Error("no");
        },
        generateQuestion: async () => ({ question: "¿Qué texto debe reemplazarse?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "No pude.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, rt, deps);
    return { ctx, sources, generated };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("flujo: el paso atascado pregunta al usuario UNA vez por tarea (origen engine), su respuesta no cierra la tarea y el resto sigue el flujo de siempre", async () => {
  const { ctx, sources } = await stuckScenario(() => "ninguno");
  const calls = ctx.find("calls", {});
  assert.ok(calls.length > 0);
  assert.equal(calls.every((c) => c.status !== "ok"), true, "nada se despachó");
  assert.equal(sources.filter((s) => s === "engine").length, BUDGET.maxStuckQuestionsPerTask, "una pregunta de atasco por tarea");
  assert.ok(sources.includes("model"), "la pregunta por información faltante sigue existiendo");
  assert.notEqual(ctx.task.state, "running");
  assert.ok(ctx.task.stopReason === "no_alternatives", `cierra por el camino de siempre: ${String(ctx.task.stopReason)}`);
  // Los pasos siguen acotados: el atasco ya no se repite 10 veces dentro de un paso.
  for (const step of ctx.find("steps", {})) assert.ok(ctx.find("calls", { stepId: step.id }).length <= BUDGET.maxAttemptsPerStep);
  const answers = Object.entries(ctx.snapshot().facts).filter(([k]) => k.startsWith("answer_"));
  assert.ok(answers.some(([, f]) => f.value?.startsWith("No pude avanzar con")), "la respuesta al atasco quedó como hecho answer_*");
});

test("flujo: cancelar en la pregunta de atasco cancela la tarea", async () => {
  const { ctx } = await stuckScenario((source) => (source === "engine" ? null : "ninguno"));
  assert.equal(ctx.task.state, "cancelled");
  assert.equal(ctx.task.stopReason, "user_cancelled");
});
