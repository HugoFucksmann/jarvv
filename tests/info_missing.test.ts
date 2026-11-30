/**
 * `info_missing` y la pregunta al usuario: solo se pregunta un dato que se sabe cuál es.
 *
 * El pre-chequeo dice qué parámetro quedó vacío (se pregunta enseguida: el resumen de la llamada rechazada lo nombra); la revisión de argumentos (D3) duda sin decir qué (primero reintenta, y si insiste se
 * pregunta cómo seguir); un parámetro que sale de los datos (`oldText`) vacío no es información que falte. El flujo completo con `runTask` está en `engine.test.ts`.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { infoMissingAction } from "../src/core/engine/call/infoMissing.ts";
import { collectSources } from "../src/core/engine/call/precheck/sources.ts";
import { precheckCall } from "../src/core/engine/call/precheck/rules.ts";
import { derivedParamNote } from "../src/core/tools/manifest.ts";
import { missingArgOf, missingArgSummary } from "../src/core/tools/missingArg.ts";
import { newContext } from "./fixtures.ts";

const ENV = { platform: "windows" as const, home: "C:\\Users\\Ana", desktop: "C:\\Users\\Ana\\Desktop", documents: "C:\\Users\\Ana\\Documents", downloads: "C:\\Users\\Ana\\Downloads" };
const noAnalyzer = async () => ({ ok: true }) as never;

test("missingArgSummary y missingArgOf: el parámetro vuelve del resumen; lo que no es de este formato no tiene parámetro", () => {
  assert.equal(missingArgOf(missingArgSummary("path", "empty")), "path");
  assert.equal(missingArgOf(missingArgSummary("recipient", "N/A")), "recipient");
  assert.equal(missingArgOf(null), null);
  assert.equal(missingArgOf("The review could not confirm the arguments from the task and the data."), null);
  assert.equal(missingArgOf("The argument 'x' is bad."), null);
});

test("catálogo: oldText de edit_file sale de los datos; path lo puede dar el usuario", () => {
  assert.match(derivedParamNote("edit_file", "oldText") ?? "", /exact fragment/);
  assert.equal(derivedParamNote("edit_file", "newText"), null);
  assert.equal(derivedParamNote("write_file", "path"), null);
  assert.equal(derivedParamNote("no_existe", "x"), null);
});

test("pre-chequeo: un parámetro obligatorio vacío es info_missing (con su nombre); oldText vacío es args_invalid con qué hacer", async () => {
  const base = { kind: "write" as const, sources: collectSources(newContext("reactive")), environment: ENV };
  const emptyPath = await precheckCall({ ...base, tool: "write_file", args: { path: "", content: "x" } }, noAnalyzer);
  assert.equal(emptyPath?.review, "info_missing");
  assert.equal(missingArgOf(emptyPath?.reason ?? null), "path");

  const emptyOldText = await precheckCall({ ...base, tool: "edit_file", args: { path: "C:\\Users\\Ana\\Desktop\\a.txt", oldText: "", newText: "x" } }, noAnalyzer);
  assert.equal(emptyOldText?.review, "args_invalid");
  assert.match(emptyOldText?.reason ?? "", /The argument 'oldText' is empty\. oldText must be an exact fragment[\s\S]*write_file with mode 'append'/);
});

/** Un paso con las llamadas indicadas (todas `info_missing`, con el resumen dado). */
function stepWithInfoMissing(summaries: readonly (string | null)[]): { ctx: ReturnType<typeof newContext>; stepId: string; ids: string[] } {
  const ctx = newContext("reactive");
  const stepId = ctx.apply({ op: "add", target: "steps", value: { instruction: "Guardar el archivo" } }).ids[0];
  const ids = summaries.map((summary, i) => ctx.apply({ op: "add", target: "calls", value: { stepId, route: "files_write", tool: "write_file", kind: "write", args: { path: "C:\\x\\a.txt" }, sig: `s${i}`, status: "info_missing", summary, ref: null } }).ids[0]);
  return { ctx, stepId, ids };
}

test("infoMissingAction: con parámetro identificado pregunta enseguida; la duda de D3 reintenta una vez y, si insiste, pregunta cómo seguir", () => {
  const withParam = stepWithInfoMissing([missingArgSummary("path", "empty")]);
  assert.equal(infoMissingAction(withParam.ctx, withParam.stepId, withParam.ids[0]), "ask_param");

  const d3Once = stepWithInfoMissing([null]);
  assert.equal(infoMissingAction(d3Once.ctx, d3Once.stepId, d3Once.ids[0]), "retry");

  const d3Twice = stepWithInfoMissing([null, "The review could not confirm the arguments from the task and the data."]);
  assert.equal(infoMissingAction(d3Twice.ctx, d3Twice.stepId, d3Twice.ids[1]), "ask_stuck");

  const mixed = stepWithInfoMissing([missingArgSummary("path", "empty"), null]);
  assert.equal(infoMissingAction(mixed.ctx, mixed.stepId, mixed.ids[1]), "retry", "el del pre-chequeo no cuenta como duda de D3");
});
