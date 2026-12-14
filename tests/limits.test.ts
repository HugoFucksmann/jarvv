/** Los topes del motor: qué se cuenta, a qué alcance y qué pasa al llegar. Una sola tabla (`engine/shared/limits.ts`), probada por tabla. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { BUDGET } from "../src/core/budget.ts";
import type { CallStatus, TaskContext } from "../src/core/ctx/index.ts";
import {
  LIMIT_SCOPES,
  checkStepLimits,
  countStep,
  escalationsExceeded,
  toolErrorSignature,
  limitValues,
  stepsExhausted,
} from "../src/core/engine/shared/limits.ts";
import { newContext } from "./fixtures.ts";

/** Un paso reactivo con `n` llamadas de cada estado indicado; devuelve el contexto y el id del paso. */
function stepWith(calls: Partial<Record<CallStatus, number>>): { ctx: TaskContext; stepId: string } {
  const ctx = newContext("reactive");
  const stepId = ctx.apply({ op: "add", target: "steps", value: { instruction: "paso" } }).ids[0];
  let n = 0;
  for (const [status, count] of Object.entries(calls) as [CallStatus, number][]) {
    for (let i = 0; i < count; i++) {
      // `args` es null solo con `args_invalid`; `sig` solo es null con él.
      const args = status === "args_invalid" ? null : {};
      const sig = status === "args_invalid" ? null : `s${n++}`;
      ctx.apply({ op: "add", target: "calls", value: { stepId, route: "web", tool: "search", kind: "read", args, sig, status, summary: null, ref: null } });
    }
  }
  return { ctx, stepId };
}

// ───────────────────────── Contadores ─────────────────────────

test("countStep: ejecución es lo que llegó a la herramienta; intento, todo menos el rechazo del usuario; lo bloqueado no ejecuta", () => {
  const { ctx, stepId } = stepWith({ ok: 2, tool_error: 1, loop_blocked: 2, args_invalid: 1, info_missing: 1, tool_rejected: 1, user_rejected: 3 });
  assert.deepEqual(countStep(ctx.find("calls", { stepId })), { executions: 3, attempts: 8, blocked: 2, argsInvalid: 1, userRejected: 3, denied: 1, rejected: 0, toolFailed: 1, sameToolError: 1 });
});

test("countStep: un denied del servidor y una llamada interrumpida cuentan como ejecutadas", () => {
  const { ctx, stepId } = stepWith({ denied: 1, interrupted: 1 });
  assert.equal(countStep(ctx.find("calls", { stepId })).executions, 2);
});

// ───────────────────────── Reglas del paso, por tabla ─────────────────────────

const CASES: { name: string; calls: Partial<Record<CallStatus, number>>; limit: string; cause: string; askFirst: boolean }[] = [
  { name: "rechazos del usuario", calls: { user_rejected: BUDGET.maxUserRejectionsPerStep }, limit: "maxUserRejectionsPerStep", cause: "user_rejected", askFirst: false },
  { name: "denegaciones (Guard, lista negra o servidor)", calls: { tool_rejected: 1, denied: BUDGET.maxDeniedPerStep - 1 }, limit: "maxDeniedPerStep", cause: "denied", askFirst: false },
  { name: "ejecuciones", calls: { ok: BUDGET.maxCallsPerStep }, limit: "maxCallsPerStep", cause: "call_cap", askFirst: true },
  { name: "intentos sin ejecución", calls: { info_missing: BUDGET.maxAttemptsPerStep }, limit: "maxAttemptsPerStep", cause: "call_cap", askFirst: true },
];

for (const c of CASES) {
  test(`tope del paso: ${c.name} → falla con ${c.cause}`, () => {
    const one = (n: number) => Object.fromEntries(Object.entries(c.calls).map(([k, v]) => [k, (v as number) + n]));
    const below = stepWith(Object.fromEntries(Object.entries(c.calls).map(([k, v]) => [k, (v as number) - 1])));
    assert.equal(checkStepLimits(below.ctx, below.stepId), null, "uno menos del tope: sigue");
    const at = stepWith(c.calls);
    assert.deepEqual(checkStepLimits(at.ctx, at.stepId), { limit: c.limit, cause: c.cause, askFirst: c.askFirst });
    const over = stepWith(one(1) as Partial<Record<CallStatus, number>>);
    assert.equal(checkStepLimits(over.ctx, over.stepId)?.limit, c.limit);
  });
}

test("un paso vacío o con pocas llamadas no alcanza ningún tope", () => {
  const { ctx, stepId } = stepWith({ ok: 1, loop_blocked: 1, args_invalid: 1, user_rejected: 1 });
  assert.equal(checkStepLimits(ctx, stepId), null);
});

test("las repeticiones bloqueadas no gastan ejecuciones: un bloqueo y las ejecuciones justo debajo del tope no llegan a él", () => {
  const { ctx, stepId } = stepWith({ ok: BUDGET.maxCallsPerStep - 1, loop_blocked: 1 });
  assert.equal(checkStepLimits(ctx, stepId), null);
});

test("los rechazos del usuario no cuentan como intentos ni como ejecuciones", () => {
  const { ctx, stepId } = stepWith({ ok: 1, user_rejected: BUDGET.maxUserRejectionsPerStep - 1 });
  const counters = countStep(ctx.find("calls", { stepId }));
  assert.equal(counters.attempts, 1);
  assert.equal(counters.executions, 1);
});

test("precedencia: si se cumplen varios, manda el primero de la tabla (rechazos del usuario, denegaciones, ejecuciones, intentos)", () => {
  const all = stepWith({ ok: BUDGET.maxCallsPerStep, denied: BUDGET.maxDeniedPerStep, user_rejected: BUDGET.maxUserRejectionsPerStep });
  assert.equal(checkStepLimits(all.ctx, all.stepId)?.cause, "user_rejected");
  const noRejections = stepWith({ ok: BUDGET.maxCallsPerStep - BUDGET.maxDeniedPerStep, denied: BUDGET.maxDeniedPerStep });
  assert.equal(checkStepLimits(noRejections.ctx, noRejections.stepId)?.cause, "denied");
  const onlyCalls = stepWith({ ok: BUDGET.maxCallsPerStep });
  assert.equal(checkStepLimits(onlyCalls.ctx, onlyCalls.stepId)?.cause, "call_cap");
});

test("los topes de calidad ya no fallan el paso: los absorbe la escalera de recuperación (repeticiones, revisión, verificación, errores de la herramienta)", () => {
  const { ctx, stepId } = stepWith({ loop_blocked: 2, args_invalid: 2, tool_error: 2 });
  assert.equal(checkStepLimits(ctx, stepId), null);
});

test("los topes del paso son por paso: las llamadas de otro paso no cuentan", () => {
  const ctx = newContext("reactive");
  const first = ctx.apply({ op: "add", target: "steps", value: { instruction: "uno" } }).ids[0];
  for (let i = 0; i < BUDGET.maxUserRejectionsPerStep; i++) {
    ctx.apply({ op: "add", target: "calls", value: { stepId: first, route: "web", tool: "search", kind: "read", args: {}, sig: `s${i}`, status: "user_rejected", summary: null, ref: null } });
  }
  assert.equal(checkStepLimits(ctx, first)?.cause, "user_rejected");
  ctx.apply({ op: "update", target: first, value: { state: "failed" } });
  const second = ctx.apply({ op: "add", target: "steps", value: { instruction: "dos" } }).ids[0];
  assert.equal(checkStepLimits(ctx, second), null, "el paso nuevo arranca de cero");
});

// ───────────────────────── Topes de la tarea ─────────────────────────

test("tarea: pasos al tope", () => {
  const ctx = newContext("reactive");
  assert.equal(stepsExhausted(ctx), false);
  for (let i = 0; i < BUDGET.maxSteps; i++) {
    const id = ctx.apply({ op: "add", target: "steps", value: { instruction: `p${i}` } }).ids[0];
    ctx.apply({ op: "update", target: id, value: { state: i % 2 === 0 ? "completed" : "failed" } });
  }
  assert.equal(stepsExhausted(ctx), true);
});

test("pasos fallidos seguidos: se cierra por ENCIMA del tope y un paso completado reinicia la racha", () => {
  const ctx = newContext("reactive");
  const step = (state: "completed" | "failed"): void => {
    const id = ctx.apply({ op: "add", target: "steps", value: { instruction: "p" } }).ids[0];
    ctx.apply({ op: "update", target: id, value: { state } });
  };
  for (let i = 1; i <= BUDGET.maxEscalations + 1; i++) {
    step("failed");
    assert.equal(escalationsExceeded(ctx), i > BUDGET.maxEscalations, `${i} fallidos seguidos`);
  }
  step("completed");
  assert.equal(ctx.consecutiveFailures(), 0, "un paso completado reinicia la racha");
  assert.equal(escalationsExceeded(ctx), false);
  for (let i = 0; i < BUDGET.maxEscalations; i++) step("failed");
  assert.equal(escalationsExceeded(ctx), false, "en el tope todavía no se excede: los fallos de antes del paso completado no se acumulan");
  assert.equal(ctx.escalations(), 2 * BUDGET.maxEscalations + 1, "el total de fallidos de la tarea sigue disponible para las ventanas de las vistas");
});

// ───────────────────────── Catálogo y /limits ─────────────────────────

test("limitValues: expone todos los topes del catálogo con su valor de BUDGET, y cada uno tiene alcance", () => {
  const values = limitValues();
  const ids = Object.keys(LIMIT_SCOPES);
  assert.deepEqual(Object.keys(values), ids);
  for (const id of ids) {
    assert.equal(typeof values[id as keyof typeof values], "number", id);
    assert.equal(values[id as keyof typeof values], BUDGET[id as keyof typeof BUDGET], id);
  }
  assert.deepEqual([...new Set(Object.values(LIMIT_SCOPES))].sort(), ["step", "task"]);
});

// ───────────────────────── Firma de un error de la herramienta (la usa la escalera: el mismo error dos veces sube a R2) ─────────────────────────

test("el mismo error se reconoce aunque cambien el pid y la duración; un código de salida distinto es otro error", () => {
  const run = (exit: number, pid: number, duration: string): string => `status: finished · exit code: ${exit} · duration: ${duration} · pid: ${pid} · cwd: C:\\Users\\Ana\nfalló`;
  assert.equal(toolErrorSignature(run(1, 111, "0.3s")), toolErrorSignature(run(1, 222, "1.9s")));
  assert.notEqual(toolErrorSignature(run(1, 111, "0.3s")), toolErrorSignature(run(2, 111, "0.3s")), "otro código de salida: el error cambió");
  assert.equal(toolErrorSignature("  EBUSY:   Resource BUSY "), toolErrorSignature("ebusy: resource busy"));
  assert.equal(toolErrorSignature(null), "");
  // El error de PowerShell repite el comando que falló: con otro comando es el mismo error.
  const elevation = (command: string): string =>
    [
      "status: finished · exit code: 1 · duration: 0.4s · pid: 33804 · cwd: C:\\Users\\hugof",
      "The command failed (exit code 1).",
      "Get-WindowsPackage : La operación solicitada requiere elevación.",
      "En línea: 1 Carácter: 1",
      `+ ${command}`,
      "+ ~~~~~~~~~~~~~~~~~~~~~~~~~~",
      "    + CategoryInfo          : NotSpecified: (:) [Get-WindowsPackage], COMException",
    ].join("\n");
  assert.equal(toolErrorSignature(elevation("Get-WindowsPackage -Online | Where-Object {$_.IdentityName -match 'Mi ...")), toolErrorSignature(elevation("Get-WindowsPackage -Online | Select-Object IdentityName")), "el comando cambia, el error no");
  const english = (position: string, command: string): string => ["The command failed (exit code 1).", "Get-X : Access is denied.", position, `+ ${command}`, "+ ~~~~"].join("\n");
  assert.equal(toolErrorSignature(english("At line:1 char:1", "Get-X")), toolErrorSignature(english("At line:1 char:9", "Get-X -Force")));
  assert.notEqual(toolErrorSignature(elevation("Get-Foo")), toolErrorSignature(elevation("Get-Foo").replace("requiere elevación", "no se encuentra la ruta")), "otro mensaje, otro error");
});

test("countStep: una escritura `not_found` (la carpeta no existe) cuenta como error de la herramienta, no como rechazo de la verificación; una lectura `not_found` no", () => {
  const ctx = newContext("reactive");
  const stepId = ctx.apply({ op: "add", target: "steps", value: { instruction: "paso" } }).ids[0];
  const add = (kind: "read" | "write", n: number) =>
    ctx.apply({ op: "add", target: "calls", value: { stepId, route: "files_write", tool: "write_file", kind, args: {}, sig: `s${n}`, status: "not_found", summary: "no existe", ref: null } }).ids[0];
  add("write", 1);
  add("write", 2);
  const read = add("read", 3);
  ctx.apply({ op: "update", target: read, value: { verdict: "rejected", reason: "no_usable_data" } });
  const counters = countStep(ctx.find("calls", { stepId }));
  assert.equal(counters.toolFailed, 2);
  assert.equal(counters.rejected, 1, "la lectura rechazada por la verificación sí es un rechazo");
});
