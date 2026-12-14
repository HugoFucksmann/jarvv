/**
 * Modo `deliberative`: antes del primer paso el usuario revisa la lista de pendientes (`engine/task/listReview.ts`): la aprueba, la edita él mismo o le pide un cambio al modelo.
 * Corre `runTask` con el motor real y dobles de los modelos; el resto del flujo es el de siempre (modo `reactive`).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BUDGET } from "../src/core/budget.ts";
import type { EngineDeps, PendingFromViewInput } from "../src/core/contracts.ts";
import { create } from "../src/core/ctx/index.ts";
import type { TaskContext, TaskMode } from "../src/core/ctx/index.ts";
import { editedList } from "../src/core/engine/task/listReview.ts";
import { runTask } from "../src/core/engine/task/runTask.ts";
import { pendingStageRequest } from "../src/core/models/stageRequests.ts";
import { TaskRuntime } from "../src/core/engine/shared/runtime.ts";
import type { ToolProvider } from "../src/core/tools/provider.ts";
import { EMPTY_BLACKLIST } from "./fixtures.ts";
import { createRefVault } from "../src/core/refs/refVault.ts";
import type { ListReviewOutcome, Waiting } from "../src/core/types/waiting.ts";
import type { ProviderTool } from "../src/core/types/provider.ts";
import { FAKE_DISK } from "./fixtures.ts";

const TIMING = { start: 0, end: 0, durationMs: 0 } as never;
const WRITE: ProviderTool = {
  name: "write_file",
  description: "write_file",
  inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, mode: { type: "string" } } },
};

interface Scenario {
  readonly mode: TaskMode;
  readonly request: string;
  /** Las listas que devuelve el modelo de pendientes, una por consulta; la última se repite. */
  readonly lists: readonly (readonly string[])[];
  /** Qué hace el usuario con cada lista que se le muestra (una respuesta por revisión). */
  readonly reviews: readonly ((items: readonly string[]) => ListReviewOutcome)[];
  /** Respuesta de D0 (`firstQuery`); sin ella, el flujo va directo a la lista del modelo. */
  readonly first?: "single" | "multi";
}

interface Outcome {
  readonly ctx: TaskContext;
  /** Las listas que se le mostraron al usuario. */
  readonly shown: readonly (readonly string[])[];
  /** El texto que recibió el modelo de pendientes en cada consulta. */
  readonly pendingViews: readonly string[];
  /** Si cada consulta a pendientes pidió razonamiento breve (`thinking`). */
  readonly pendingThinking: readonly boolean[];
  /** Instrucción de cada paso, en el orden en que corrieron. */
  readonly steps: readonly string[];
}

async function run(s: Scenario): Promise<Outcome> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-review-"));
  try {
    let t = 1_700_000_000_000;
    const ctx = create.context(
      { id: "task_review", request: s.request, mode: s.mode },
      { now: () => (t += 100), summaryMax: 2500, argsStringMax: 2000, factValueMax: 500, jsonMaxDepth: 6 },
    );
    const shown: (readonly string[])[] = [];
    const pendingViews: string[] = [];
    const pendingThinking: boolean[] = [];
    const runtime: TaskRuntime = new TaskRuntime({
      onChange: (w: Waiting | null) => {
        if (w?.kind === "approval") queueMicrotask(() => runtime.resolveApproval(w.request.id, true));
        if (w?.kind !== "list") return;
        const review = s.reviews[shown.length];
        shown.push(w.request.items);
        assert.ok(review !== undefined, "la tarea mostró una lista más de las previstas");
        const outcome = review(w.request.items);
        queueMicrotask(() => {
          if (outcome.kind === "approved") runtime.resolveListReview(w.request.id, outcome.items === undefined ? { approved: true } : { approved: true, items: outcome.items });
          else if (outcome.kind === "rejected") runtime.resolveListReview(w.request.id, { approved: false, ...(outcome.instruction === null ? {} : { instruction: outcome.instruction }) });
          else runtime.cancel();
        });
      },
    });

    const server: ToolProvider = {
      name: "jarvis_files_write",
      version: "t",
      listTools: async () => [WRITE],
      callTool: async () => ({ content: [{ type: "text", text: "ok" }] }),
      isConnected: () => true,
      reconnect: async () => undefined,
    };
    let listCalls = 0;
    const deps: EngineDeps = {
      registry: {
        getProvider: (n) => (n === "jarvis_files_write" ? server : undefined),
        getDiscoveredTools: async (n) => (n === "jarvis_files_write" ? [WRITE] : []),
        getUnavailableServers: () => ({}),
        validateToolExists: async () => true,
        notifyTaskEnd: async () => undefined,
      },
      decision: {
        chooseRoute: async () => ({ action: "route", route: "files_write", probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        chooseTool: async (input) => ({ action: "tool", tool: input.tools[0], probabilities: {}, rawInput: "", rawOutput: "", shortcut: true }),
        reviewArgs: async () => ({ review: "approved", probabilities: { approved: 1 }, rawInput: "", rawOutput: "" }),
        verifyResult: async () => ({ answers: { ok: 0.95, cumple: 0.95 }, rawInput: "", rawOutput: "" }),
        checkCompletion: async () => ({ requestComplete: 0.99, rawInput: "", rawOutput: "" }),
        ...(s.first === undefined ? {} : { firstQuery: async () => ({ kind: s.first as "single" | "multi", probabilities: {}, multi: 0, rawInput: "", rawOutput: "" }) }),
      },
      llm: {
        generateReplaceFromView: async () => ({ replace: [], rawInput: "", rawOutput: "" }),
        generatePendingFromView: async (input: PendingFromViewInput) => {
          pendingViews.push(input.view);
          pendingThinking.push(input.thinking === true);
          const list = s.lists[Math.min(listCalls++, s.lists.length - 1)];
          return { pending: [...list], rawInput: "", rawOutput: "" };
        },
        generateArgumentsFromView: async (input) => ({
          args: { path: `C:\\Users\\Ana\\${ctx.find("steps", {}).length}.txt`, content: input.view.length > 0 ? "x" : "y", mode: "rewrite" },
          rawInput: "",
          rawOutput: "",
          timing: TIMING,
        }),
        generateQuestion: async () => ({ question: "¿?", rawInput: "", rawOutput: "" }),
        generateFinalFromView: async () => ({ response: "Listo.", rawInput: "", rawOutput: "" }),
      },
      vault: createRefVault({ dir: path.join(dir, "refs") }),
      guardScope: { protectedDirs: [], relativeBases: [dir] },
      blacklist: EMPTY_BLACKLIST,
      environment: async () => ({ platform: "windows", home: "C:\\Users\\Ana" }),
      autoMode: () => true,
      disk: FAKE_DISK,
    };
    await runTask(ctx, runtime, deps);
    return { ctx, shown, pendingViews, pendingThinking, steps: ctx.find("steps", {}).map((x) => x.instruction) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const approve = (): ListReviewOutcome => ({ kind: "approved" });

test("deliberative: la lista del modelo se muestra antes del primer paso y, aprobada, corre tal cual", async () => {
  const out = await run({ mode: "deliberative", request: "Crear a.txt y b.txt", lists: [["Crear a.txt", "Crear b.txt"]], reviews: [approve] });
  assert.deepEqual(out.shown, [["Crear a.txt", "Crear b.txt"]]);
  assert.deepEqual(out.steps, ["Crear a.txt", "Crear b.txt"]);
  assert.equal(out.ctx.task.state, "completed");
  assert.equal(out.pendingViews.length, 1, "aprobar no consulta al modelo de nuevo");
  assert.deepEqual(out.pendingThinking, [true], "la lista que el usuario revisa se genera con razonamiento breve");
});

test("reactive: no hay revisión; la lista corre directo", async () => {
  const out = await run({ mode: "reactive", request: "Crear a.txt y b.txt", lists: [["Crear a.txt", "Crear b.txt"]], reviews: [] });
  assert.deepEqual(out.shown, []);
  assert.deepEqual(out.steps, ["Crear a.txt", "Crear b.txt"]);
  assert.equal(out.ctx.task.state, "completed");
  assert.deepEqual(out.pendingThinking, [false], "en reactive la lista no lleva razonamiento");
});

test("deliberative: la lista que edita el usuario (ítems cambiados, quitados, reordenados y nuevos) es la que corre, sin consultar al modelo", async () => {
  const out = await run({
    mode: "deliberative",
    request: "Crear a.txt, b.txt y c.txt",
    lists: [["Crear a.txt", "Crear b.txt", "Crear c.txt"]],
    reviews: [() => ({ kind: "approved", items: ["Crear c.txt", "Crear d.txt"] })],
  });
  assert.deepEqual(out.steps, ["Crear c.txt", "Crear d.txt"]);
  assert.equal(out.pendingViews.length, 1, "el modelo solo armó la lista inicial");
  assert.equal(out.ctx.task.state, "completed");
});

test("deliberative: pedirle un cambio al modelo rehace la lista con la instrucción a la vista (USER) y se muestra de nuevo", async () => {
  const out = await run({
    mode: "deliberative",
    request: "Crear a.txt",
    lists: [["Crear a.txt"], ["Crear a.txt", "Comprimir a.txt en un zip"]],
    reviews: [() => ({ kind: "rejected", instruction: "agregá un paso para comprimir" }), approve],
  });
  assert.deepEqual(out.shown, [["Crear a.txt"], ["Crear a.txt", "Comprimir a.txt en un zip"]]);
  assert.equal(out.pendingViews.length, 2);
  assert.deepEqual(out.pendingThinking, [true, true], "el pedido de cambios también se resuelve con razonamiento breve");
  assert.doesNotMatch(out.pendingViews[0], /feedback:/);
  assert.match(out.pendingViews[1], /PENDING:\n1\. Crear a\.txt/, "el modelo ve la lista que se le mostró al usuario");
  assert.match(out.pendingViews[1], /USER:\n<obs>\nfeedback: agregá un paso para comprimir\n<\/obs>/);
  assert.deepEqual(out.steps, ["Crear a.txt", "Comprimir a.txt en un zip"]);
  assert.equal(out.ctx.task.state, "completed");
});

test("deliberative: rechazar la lista sin instrucción, o cancelar, cancela la tarea sin ejecutar nada", async () => {
  for (const decision of [{ kind: "rejected", instruction: null } as const, { kind: "cancelled" } as const]) {
    const out = await run({ mode: "deliberative", request: "Crear a.txt", lists: [["Crear a.txt"]], reviews: [() => decision] });
    assert.equal(out.ctx.task.state, "cancelled");
    assert.equal(out.ctx.task.stopReason, "user_cancelled");
    assert.deepEqual(out.steps, []);
  }
});

test("deliberative: un pedido de una sola acción también se muestra (la lista es el pedido) y se puede editar", async () => {
  const approved = await run({ mode: "deliberative", request: "Crear a.txt", first: "single", lists: [["no se usa"]], reviews: [approve] });
  assert.deepEqual(approved.shown, [["Crear a.txt"]]);
  assert.deepEqual(approved.steps, ["Crear a.txt"]);
  assert.equal(approved.pendingViews.length, 0, "una acción sin hilo no consulta a pendientes");

  const edited = await run({
    mode: "deliberative",
    request: "Crear a.txt",
    first: "single",
    lists: [["no se usa"]],
    reviews: [() => ({ kind: "approved", items: ["Crear a.txt", "Crear b.txt"] })],
  });
  assert.deepEqual(edited.steps, ["Crear a.txt", "Crear b.txt"]);
  assert.equal(edited.ctx.task.state, "completed");
});

test("editedList: sin espacios sobrantes, sin vacíos ni repetidos, con el tope de pasos y vacía si no queda nada", () => {
  assert.deepEqual(editedList(["  Crear a.txt ", "", "   ", "crear a.txt", "Crear b.txt"]), ["Crear a.txt", "Crear b.txt"]);
  assert.deepEqual(editedList(["", "  "]), []);
  assert.equal(editedList(Array.from({ length: BUDGET.maxSteps + 5 }, (_, i) => `Paso ${i}`)).length, BUDGET.maxSteps);
  assert.ok(editedList(["x".repeat(BUDGET.caps.step + 500)])[0].length <= BUDGET.caps.step);
});

test("TaskRuntime: aprobar con una lista editada, rechazar con instrucción vacía y resolver con un id ajeno", async () => {
  const runtime = new TaskRuntime();
  const pending = runtime.requestListReview({ items: ["a", "b"] });
  const waiting = runtime.waiting;
  assert.ok(waiting?.kind === "list" && waiting.request.items.length === 2);
  assert.equal(runtime.resolveListReview("otro", { approved: true }), false);
  assert.equal(runtime.resolveListReview(waiting.request.id, { approved: true, items: ["b"] }), true);
  assert.deepEqual(await pending, { kind: "approved", items: ["b"] });

  const second = runtime.requestListReview({ items: ["a"] });
  const next = runtime.waiting;
  assert.ok(next?.kind === "list");
  runtime.resolveListReview(next.request.id, { approved: false, instruction: "   " });
  assert.deepEqual(await second, { kind: "rejected", instruction: null }, "una instrucción vacía cuenta como rechazo sin instrucción");
});

test("pendingStageRequest: sin thinking por defecto; con `thinking` pide razonamiento breve y sube el tope de tokens", () => {
  const plain = pendingStageRequest({ view: "REQUEST: x" });
  assert.equal(plain.thinking, false);
  assert.equal(plain.maxTokens, BUDGET.pending.maxTokens);
  const reviewed = pendingStageRequest({ view: "REQUEST: x", thinking: true });
  assert.equal(reviewed.thinking, true);
  assert.equal(reviewed.maxTokens, BUDGET.pending.thinkingMaxTokens);
  assert.ok(BUDGET.pending.thinkingMaxTokens > BUDGET.pending.maxTokens);
});
