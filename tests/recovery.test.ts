/** Escalera de recuperación (`engine/shared/recovery.ts`, doc de rediseño 02): la Tabla A por estado, los presupuestos por escalón, las exclusiones y el agotamiento. */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { CallStatus, TaskContext, VerdictReason } from "../src/core/ctx/index.ts";
import { REVIEW_ARGS_INVALID_NOTE } from "../src/core/recovery.ts";
import { FIRST_ATTEMPT, ladderOf, nextAttempt, reactionOf, routeExhausted } from "../src/core/recovery.ts";
import { newContext } from "./fixtures.ts";

interface Spec {
  readonly status: CallStatus;
  readonly route?: string;
  readonly tool?: string;
  readonly kind?: "read" | "write";
  readonly summary?: string | null;
  readonly verdict?: { readonly reason: VerdictReason };
}

function stepWith(specs: readonly Spec[]): { ctx: TaskContext; stepId: string } {
  const ctx = newContext("reactive");
  const stepId = ctx.apply({ op: "add", target: "steps", value: { instruction: "paso" } }).ids[0];
  specs.forEach((c, i) => {
    const args = c.status === "args_invalid" ? null : {};
    const sig = c.status === "args_invalid" ? null : `s${i}`;
    const id = ctx.apply({
      op: "add",
      target: "calls",
      value: { stepId, route: c.route ?? "web", tool: c.tool ?? "web_search", kind: c.kind ?? "read", args, sig, status: c.status, summary: c.summary ?? null, ref: null },
    }).ids[0];
    if (c.verdict !== undefined) ctx.apply({ op: "update", target: id, value: { verdict: "rejected", reason: c.verdict.reason } });
  });
  return { ctx, stepId };
}

const calls = (specs: readonly Spec[]) => {
  const { ctx, stepId } = stepWith(specs);
  return ctx.find("calls", { stepId });
};

test("el primer intento del paso es R3 sin exclusiones (Decisión 1 entre todas las rutas)", () => {
  const { ctx, stepId } = stepWith([]);
  assert.deepEqual(nextAttempt(ctx, stepId), FIRST_ATTEMPT);
});

test("Tabla A: el escalón mínimo de cada fallo", () => {
  const rows: [Spec[], string][] = [
    [[{ status: "exception" }], "R0"],
    [[{ status: "exception" }, { status: "interrupted" }], "R1"],
    [[{ status: "tool_error", summary: "EBUSY" }], "R1"],
    [[{ status: "tool_error", summary: "EBUSY" }, { status: "tool_error", summary: "EACCES" }], "R1"],
    [[{ status: "tool_error", summary: "EBUSY" }, { status: "tool_error", summary: "EBUSY" }], "R2"],
    [[{ status: "not_found" }], "R1"],
    [[{ status: "no_data" }], "R2"],
    [[{ status: "args_invalid", summary: "ruta inexistente" }], "R1"],
    [[{ status: "args_invalid", summary: REVIEW_ARGS_INVALID_NOTE }], "R1"],
    [[{ status: "args_invalid", summary: REVIEW_ARGS_INVALID_NOTE }, { status: "args_invalid", summary: REVIEW_ARGS_INVALID_NOTE }], "R4"],
    [[{ status: "loop_blocked" }], "R1"],
    [[{ status: "loop_blocked" }, { status: "loop_blocked" }], "R2"],
    [[{ status: "tool_rejected" }], "R1"],
    [[{ status: "tool_rejected" }, { status: "tool_rejected" }], "R2"],
    [[{ status: "denied" }], "R2"],
    [[{ status: "user_rejected" }], "R1"],
    [[{ status: "info_missing" }], "R1"],
    [[{ status: "waiting_input" }], "R1"],
    [[{ status: "ok", verdict: { reason: "no_usable_data" } }], "R2"],
    [[{ status: "ok", verdict: { reason: "not_accomplished" } }], "R1"],
    [[{ status: "ok", verdict: { reason: "not_accomplished" } }, { status: "ok", verdict: { reason: "not_accomplished" } }], "R2"],
  ];
  for (const [specs, min] of rows) assert.equal(reactionOf(calls(specs)).min, min, specs.map((s) => s.status + (s.summary ? `(${s.summary.slice(0, 10)})` : "")).join(" → "));
});

test("R1 fija ruta y herramienta; R2 fija la ruta y excluye la herramienta que falló; R3 excluye la ruta", () => {
  const r1 = ladderOf(calls([{ status: "tool_error", summary: "EBUSY", route: "files", tool: "write_file" }])).next;
  assert.deepEqual(r1, { kind: "attempt", rung: "R1", route: "files", tool: "write_file", excludeTools: [], excludeRoutes: [] });

  const r2 = ladderOf(calls([{ status: "no_data", route: "web", tool: "web_search" }])).next;
  assert.deepEqual(r2, { kind: "attempt", rung: "R2", route: "web", tool: null, excludeTools: ["web_search"], excludeRoutes: [] });

  // R2 dos veces (presupuesto 2) y después R3: la ruta sale de las opciones de D1.
  const r3 = ladderOf(
    calls([
      { status: "no_data", route: "web", tool: "web_search" },
      { status: "no_data", route: "web", tool: "fetch_page" },
      { status: "no_data", route: "web", tool: "read_feed" },
    ]),
  );
  assert.deepEqual(r3.rungs, ["R2", "R2", "R3"]);
  assert.deepEqual(r3.next, { kind: "attempt", rung: "R3", route: null, tool: null, excludeTools: ["web_search", "fetch_page"], excludeRoutes: ["web"] });
});

test("presupuestos: R0 1, R1 2, R2 2, R3 1; agotados, el paso llega al ítem (R4) con la causa de la última llamada", () => {
  const ladder = ladderOf(
    calls([
      { status: "exception" }, // → R0
      { status: "exception" }, // → R1
      { status: "tool_error", summary: "A" }, // → R1
      { status: "tool_error", summary: "B" }, // R1 agotado → R2
      { status: "tool_error", summary: "C" }, // → R2
      { status: "tool_error", summary: "D" }, // R2 agotado → R3
      { status: "tool_error", summary: "E" }, // R3 agotado → R4
    ]),
  );
  assert.deepEqual(ladder.rungs, ["R0", "R1", "R1", "R2", "R2", "R3", "R4"]);
  assert.deepEqual(ladder.next, { kind: "exhausted", cause: "tool_failed", rung: "R4" });
});

test("not_found en una lectura: agotado R1 va directo al ítem (encontralo primero), sin cambiar de herramienta ni de ruta", () => {
  const ladder = ladderOf(calls([{ status: "not_found" }, { status: "not_found" }, { status: "not_found" }]));
  assert.deepEqual(ladder.rungs, ["R1", "R1", "R4"]);
  assert.equal(ladder.next.kind === "exhausted" && ladder.next.cause, "verify_rejected");
});

test("la causa del paso agotado la da la última llamada", () => {
  const cause = (specs: Spec[]) => {
    const next = ladderOf(calls(specs)).next;
    return next.kind === "exhausted" ? next.cause : null;
  };
  assert.equal(cause([{ status: "args_invalid", summary: REVIEW_ARGS_INVALID_NOTE }, { status: "args_invalid", summary: REVIEW_ARGS_INVALID_NOTE }]), "review_rejected");
  const sixVerify = Array.from({ length: 6 }, (): Spec => ({ status: "ok", verdict: { reason: "not_accomplished" } }));
  assert.equal(cause(sixVerify), "verify_rejected");
  const sixBlocked = Array.from({ length: 6 }, (): Spec => ({ status: "loop_blocked" }));
  assert.equal(cause(sixBlocked), "repeat_blocked");
});

test("una ruta fija sin herramientas que ofrecer sube a R3 y la excluye", () => {
  const attempt = ladderOf(calls([{ status: "no_data", route: "web", tool: "web_search" }])).next;
  assert.equal(attempt.kind, "attempt");
  if (attempt.kind !== "attempt") return;
  assert.deepEqual(routeExhausted(attempt), { kind: "attempt", rung: "R3", route: null, tool: null, excludeTools: ["web_search"], excludeRoutes: ["web"] });
});

test("un error de la herramienta se juzga por su estado aunque quede con veredicto `no_usable_data`: R1, no R2", () => {
  assert.equal(reactionOf(calls([{ status: "tool_error", summary: "EBUSY", verdict: { reason: "no_usable_data" } }])).min, "R1");
  assert.equal(reactionOf(calls([{ status: "exception", verdict: { reason: "no_usable_data" } }])).min, "R0");
});

test("lo que trae información nueva (respuesta, rechazo del usuario, proceso que pregunta) reintenta en R1 sin gastar presupuesto", () => {
  const ladder = ladderOf(calls([{ status: "waiting_input", tool: "run_command", route: "terminal" }, { status: "waiting_input", tool: "run_command", route: "terminal" }, { status: "waiting_input", tool: "run_command", route: "terminal" }, { status: "info_missing", tool: "run_command", route: "terminal" }, { status: "user_rejected", tool: "run_command", route: "terminal" }]));
  assert.deepEqual(ladder.rungs, ["R1", "R1", "R1", "R1", "R1"]);
  assert.deepEqual(ladder.next, { kind: "attempt", rung: "R1", route: "terminal", tool: "run_command", excludeTools: [], excludeRoutes: [] });
  // Y no consumen el presupuesto de los fallos de verdad: después de ellos, dos errores distintos siguen en R1.
  const after = ladderOf(calls([{ status: "info_missing" }, { status: "info_missing" }, { status: "tool_error", summary: "A" }, { status: "tool_error", summary: "B" }]));
  assert.deepEqual(after.rungs, ["R1", "R1", "R1", "R1"]);
});

test("un proceso que sigue corriendo (rechazado porque todavía no terminó) reintenta con la misma herramienta; agotado R1, el ítem", () => {
  const running: Spec = { status: "ok", route: "terminal", tool: "run_command", summary: "status: running · duration: 1.0s · pid: 4321", verdict: { reason: "no_usable_data" } };
  const ladder = ladderOf(calls([running, running, running]));
  assert.deepEqual(ladder.rungs, ["R1", "R1", "R4"]);
});

test("ruta inexistente: repetir (`loop_blocked`) una lectura que dio `not_found`, en este paso o en uno anterior de la tarea, lleva al ítem (R4)", () => {
  // Corrida real 2026-12-17: tras `not_found` y dos `loop_blocked`, la escalera siguió con find_files, search_content y run_command sobre la misma ruta.
  const here = calls([{ status: "not_found", tool: "read_file" }]);
  const blocked = { ...here[0], id: "cx", status: "loop_blocked" as const };
  assert.equal(ladderOf([...here, blocked]).next.kind, "exhausted");
  // Otro paso: la firma de la lectura que no halló la ruta viene de la tarea.
  const other = calls([{ status: "loop_blocked", tool: "read_file" }]);
  assert.equal(ladderOf(other).next.kind, "attempt", "sin saber nada de antes, un reintento");
  assert.equal(ladderOf(other, new Set([other[0].sig as string])).next.kind, "exhausted");
});
