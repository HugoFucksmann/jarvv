/** El visor de la traza muestra D1 y D2 por sus preguntas y opciones: un atajo (una sola opción, sin consultar al modelo) también debe traer su opción. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { slimQuery } from "../src/core/trace/format.ts";
import type { ModelRecord } from "../src/core/trace/types.ts";

const record = (stage: ModelRecord["stage"], input: unknown, output: unknown): ModelRecord => ({
  seq: 1,
  stage,
  step: "s1",
  n: 1,
  startedAt: 0,
  durationMs: 0,
  input: JSON.stringify(input),
  output: JSON.stringify(output),
  error: null,
  link: { call: null, plan: null, fact: null, result: false },
});

test("D2 con una sola herramienta: la opción ofrecida y la elegida salen en `offered` y `output`, marcada como atajo", () => {
  const q = slimQuery(record("tool", { state: "x", single_tool: "run_command" }, { choice: "run_command", source: "single_tool_shortcut" }));
  assert.equal(q.shortcut, true);
  assert.deepEqual(q.offered, ["run_command"]);
  assert.deepEqual(q.output, { selected_tool: { choice: "run_command", p: { run_command: 1 } } });
  assert.equal(q.model, null);
});

test("D1 con una sola ruta: igual, con la clave `route`", () => {
  const q = slimQuery(record("route", { state: "x", single_option: "web" }, { choice: "web", source: "single_option_shortcut" }));
  assert.equal(q.shortcut, true);
  assert.deepEqual(q.offered, ["web"]);
  assert.deepEqual(q.output, { route: { choice: "web", p: { web: 1 } } });
});

test("una decisión consultada al modelo no es un atajo y conserva sus opciones y probabilidades", () => {
  const input = { state: "x", questions: { selected_tool: { type: "choice", criteria: { a: "A", b: "B" } } } };
  const output = { model: "d", answers: { selected_tool: { type: "choice", choice: "a", probabilities: { a: 0.9, b: 0.1 } } }, usage: { input_tokens: 5, output_tokens: 0 } };
  const q = slimQuery(record("tool", input, output));
  assert.equal(q.shortcut, false);
  assert.deepEqual(q.offered, ["a", "b"]);
  assert.deepEqual(q.output, { selected_tool: { choice: "a", p: { a: 0.9, b: 0.1 } } });
});

test("una entrada con otra clave que la de la etapa no se toma por atajo", () => {
  const q = slimQuery(record("tool", { state: "x", single_option: "run_command" }, { choice: "run_command", source: "single_tool_shortcut" }));
  assert.equal(q.shortcut, false);
});
