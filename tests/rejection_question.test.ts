/**
 * Pregunta tras un rechazo del usuario y ruta de lo escrito en la nota de estado.
 *
 * A: un paso que falla por `user_rejected` pausa la tarea una vez y le pregunta qué cambiar (`rejectionQuestion`, `firstUserRejection`, `failureQuestion`): el diálogo de aprobación
 * no trae motivo, así que sin la pregunta el modelo repite la misma operación. El flujo completo con `runTask` está en `engine.test.ts`.
 * B: la nota de estado que escribe el código dice dónde quedó cada archivo (`→ ruta`), porque el texto del modelo final a veces nombra otro.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { create } from "../src/core/ctx/index.ts";
import type { JsonObject, TaskContext } from "../src/core/ctx/index.ts";
import { windowOptions } from "../src/core/engine/shared/decisionInputs.ts";
import { failureQuestion, firstUserRejection, rejectionQuestion } from "../src/core/engine/shared/ask.ts";
import { renderStatusNote } from "../src/core/render/index.ts";

function makeCtx(id: string): TaskContext {
  let t = 1_700_000_000_000;
  return create.context({ id, request: "Guardar un resumen", mode: "reactive" }, { now: () => (t += 100), summaryMax: 2500, argsStringMax: 2000, factValueMax: 500, jsonMaxDepth: 6 });
}

type Spec = { readonly status: "user_rejected" | "ok" | "info_missing" | "loop_blocked"; readonly args?: JsonObject; readonly tool?: string; readonly summary?: string | null; readonly approved?: boolean };

function stepWith(ctx: TaskContext, instruction: string, calls: readonly Spec[]): string {
  for (const open of ctx.find("steps", { state: "running" })) ctx.apply({ op: "update", target: open.id, value: { state: "failed" } });
  const stepId = ctx.apply({ op: "add", target: "steps", value: { instruction } }).ids[0];
  for (const [i, c] of calls.entries()) {
    const id = ctx.apply({
      op: "add",
      target: "calls",
      value: { stepId, route: "files_write", tool: c.tool ?? "write_file", kind: "write", args: c.args ?? { path: "C:\\x\\a.txt", content: "hola", mode: "rewrite" }, sig: `S${stepId}${i}`, status: c.status, summary: c.summary ?? null, ref: null },
    }).ids[0];
    if (c.approved === true) ctx.apply({ op: "update", target: id, value: { verdict: "approved", reason: null } });
  }
  return stepId;
}

// ───────────────────────── A ─────────────────────────

test("rejectionQuestion: dice qué operación rechazó (herramienta y ruta), para qué paso, y que se puede dar otra forma o cancelar", () => {
  const ctx = makeCtx("t_rq");
  const stepId = stepWith(ctx, "Añadir consejos prácticos", [{ status: "user_rejected" }]);
  const text = rejectionQuestion("Añadir consejos prácticos", firstUserRejection(ctx, stepId)!);
  assert.match(text, /Rechazaste write_file sobre «C:\\x\\a\.txt»/);
  assert.match(text, /«Añadir consejos prácticos»/);
  assert.match(text, /No sé qué querías distinto/);
  assert.match(text, /cancelá la tarea/);
});

test("rejectionQuestion: sin ruta en los argumentos nombra el comando; sin ninguno, solo la herramienta", () => {
  const ctx = makeCtx("t_rq2");
  const withCommand = stepWith(ctx, "Borrar temporales", [{ status: "user_rejected", tool: "run_command", args: { command: "Remove-Item C:\\temp\\* -Recurse" } }]);
  assert.match(rejectionQuestion("Borrar temporales", firstUserRejection(ctx, withCommand)!), /Rechazaste run_command sobre «Remove-Item C:\\temp\\\* -Recurse»/);
  const bare = stepWith(ctx, "Apagar", [{ status: "user_rejected", tool: "power", args: {} }]);
  assert.match(rejectionQuestion("Apagar", firstUserRejection(ctx, bare)!), /Rechazaste power \(paso/);
});

test("firstUserRejection: la primera rechazada del paso (la decisión del usuario, no el eco automático); undefined si no hubo", () => {
  const ctx = makeCtx("t_fur");
  const stepId = stepWith(ctx, "Escribir", [
    { status: "ok", args: { path: "C:\\x\\antes.txt" } },
    { status: "user_rejected", args: { path: "C:\\x\\primera.txt" }, summary: "Rechazado manualmente por el usuario" },
    { status: "user_rejected", args: { path: "C:\\x\\primera.txt" }, summary: "The user already rejected this exact operation in this task." },
  ]);
  assert.equal(firstUserRejection(ctx, stepId)?.args?.path, "C:\\x\\primera.txt");
  assert.equal(firstUserRejection(ctx, stepWith(ctx, "Otro", [{ status: "ok" }])), undefined);
});

test("failureQuestion: stuck si el paso se atascó por un dato que falta; rejected si falló por un rechazo del usuario; nada en el resto", () => {
  const ctx = makeCtx("t_fq");
  const missing = stepWith(ctx, "Editar", [{ status: "info_missing", tool: "edit_file" }, { status: "loop_blocked", tool: "edit_file" }]);
  assert.equal(failureQuestion(ctx, missing, "repeat_blocked"), "stuck");
  assert.equal(failureQuestion(ctx, missing, "call_cap"), "stuck");
  assert.equal(failureQuestion(ctx, missing, "user_rejected"), null, "sin rechazo del usuario en el paso no hay pregunta de rechazo");

  const rejected = stepWith(ctx, "Escribir", [{ status: "user_rejected" }, { status: "user_rejected" }]);
  assert.equal(failureQuestion(ctx, rejected, "user_rejected"), "rejected");
  assert.equal(failureQuestion(ctx, rejected, "repeat_blocked"), null, "otras causas no preguntan por el rechazo");
  for (const cause of ["denied", "tool_failed", "verify_rejected", "review_rejected", "no_tools"] as const) assert.equal(failureQuestion(ctx, rejected, cause), null, cause);
});

// ───────────────────────── B ─────────────────────────

test("renderStatusNote: cada cambio realizado lleva la ruta que dejó (→ ruta); sin cambios dice «ninguno»", () => {
  const ctx = makeCtx("t_note");
  stepWith(ctx, "Crear la carpeta", [{ status: "ok", tool: "create_folder", args: { path: "C:\\Users\\Ana\\Desktop\\jarvis" }, approved: true }]);
  stepWith(ctx, "Guardar el itinerario", [{ status: "ok", args: { path: "C:\\Users\\Ana\\Desktop\\jarvis.md", content: "x", mode: "rewrite" }, approved: true }]);
  ctx.apply({ op: "finish", target: "task", value: { state: "partial", stopReason: "no_alternatives" } });
  const note = renderStatusNote(ctx.view.forFallback(windowOptions()), ["Añadir consejos"])!;
  assert.match(note, /files_write\/create_folder ok \(approved\) → C:\\Users\\Ana\\Desktop\\jarvis$/m);
  assert.match(note, /files_write\/write_file ok \(approved\) → C:\\Users\\Ana\\Desktop\\jarvis\.md$/m);

  const empty = makeCtx("t_note2");
  empty.apply({ op: "finish", target: "task", value: { state: "failed", stopReason: "no_alternatives" } });
  assert.match(renderStatusNote(empty.view.forFallback(windowOptions()), [])!, /Cambios realizados en la computadora: ninguno\./);
});

test("renderStatusNote: una herramienta que no escribe en una ruta (run_command) no lleva flecha", () => {
  const ctx = makeCtx("t_note3");
  stepWith(ctx, "Correr", [{ status: "ok", tool: "run_command", args: { command: "Get-Date", cwd: "C:\\Users\\Ana" }, approved: true }]);
  ctx.apply({ op: "finish", target: "task", value: { state: "partial", stopReason: "no_alternatives" } });
  const note = renderStatusNote(ctx.view.forFallback(windowOptions()), [])!;
  assert.ok(note.includes("run_command"), note);
  assert.ok(!note.includes("→"), note);
});
