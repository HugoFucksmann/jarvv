/**
 * El libro de requisitos hace hasta tres consultas en paralelo (tipo, lecturas, entregable) pero es UNA etapa de la traza: sus respuestas se unen en una sola con la forma
 * de cualquier otra decisión, así el visor la interpreta (modelo, tokens y probabilidades de cada pregunta, incluida la de tipo `score`).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeResponseTexts } from "../src/core/models/decision.ts";
import { slimQuery } from "../src/core/trace/format.ts";
import type { ModelRecord } from "../src/core/trace/types.ts";

const types = JSON.stringify({
  model: "d3:2b-text",
  answers: { t0: { type: "choice", choice: "info", probabilities: { info: 0.97123, act: 0.02877 } } },
  usage: { input_tokens: 586, output_tokens: 0 },
});
const reads = JSON.stringify({ model: "d3:2b-text", answers: { g0: { type: "noul", noul: 0.91234 } }, usage: { input_tokens: 1309, output_tokens: 0 } });
const deliverable = JSON.stringify({
  model: "d3:2b-text",
  answers: { d0: { type: "score", score: 2.52238, probabilities: { "0": 0.0485, "1": 0.0951, "2": 0.3328, "3": 0.3327, "4": 0.1909 } } },
  usage: { input_tokens: 1105, output_tokens: 3 },
});

const record = (output: string): ModelRecord => ({
  seq: 1,
  stage: "requirements",
  step: "s3",
  n: 7,
  startedAt: 0,
  durationMs: 279,
  input: "entrada cruda",
  output,
  error: null,
  link: { call: null, fact: null, result: true },
});

test("mergeResponseTexts: une las respuestas en un solo JSON con todas las preguntas, el modelo y los tokens sumados", () => {
  const merged = JSON.parse(mergeResponseTexts([types, reads, deliverable])) as { model: string; answers: Record<string, unknown>; usage: { input_tokens: number; output_tokens: number } };
  assert.equal(merged.model, "d3:2b-text");
  assert.deepEqual(Object.keys(merged.answers), ["t0", "g0", "d0"]);
  assert.deepEqual(merged.usage, { input_tokens: 586 + 1309 + 1105, output_tokens: 3 });
});

test("mergeResponseTexts: sin la consulta del entregable une solo las otras dos", () => {
  const merged = JSON.parse(mergeResponseTexts([types, reads])) as { answers: Record<string, unknown> };
  assert.deepEqual(Object.keys(merged.answers), ["t0", "g0"]);
});

test("mergeResponseTexts: si una respuesta no tiene la forma esperada devuelve los textos tal cual, uno por línea", () => {
  assert.equal(mergeResponseTexts([types, "no es json"]), `${types}\nno es json`);
});

test("el visor de la traza interpreta la etapa de requisitos: modelo, tokens y las tres clases de respuesta", () => {
  const q = slimQuery(record(mergeResponseTexts([types, reads, deliverable])));
  assert.equal(q.model, "d3:2b-text");
  assert.deepEqual(q.tokens, { input: 3000, output: 3 });
  assert.deepEqual(q.output, {
    t0: { choice: "info", p: { info: 0.9712, act: 0.0288 } },
    g0: { noul: 0.9123 },
    d0: { score: 2.5224, p: { "0": 0.0485, "1": 0.0951, "2": 0.3328, "3": 0.3327, "4": 0.1909 } },
  });
});
