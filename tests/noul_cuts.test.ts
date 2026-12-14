/**
 * Cortes de las preguntas `noul` (una `noul` devuelve la probabilidad del «sí»: 0,5 es «no sé» y cuanto más lejos, más seguro).
 * Medidos con los datasets del eval (`docs/evaluacion`, `eval/GUIA_DECISION.md` §2.4): `ok` aprueba desde 0,3 y `cumple` desde 0,6; D0 `multi` lleva criterios true/false.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { verdictOf } from "../src/core/engine/call/verify.ts";
import { DECISION_PROMPTS } from "../src/core/models/prompts/decision.ts";

test("verificación: los cortes de `ok` (0,1, su zona acepta) y `cumple` (0,6) se aplican por pregunta, cada una con su motivo de rechazo", () => {
  assert.deepEqual(verdictOf({ ok: 0.35, cumple: 0.9 }), { verdict: "approved", reason: null });
  assert.deepEqual(verdictOf({ ok: 0.3, cumple: 0.6 }), { verdict: "approved", reason: null }, "el corte aprueba: es «desde»");
  // F3c: `ok` en su zona de duda (0,1 a 0,3) acepta; sobre 0,1 los «sí» son el 99 %.
  assert.deepEqual(verdictOf({ ok: 0.25, cumple: 0.9 }), { verdict: "approved", reason: null });
  assert.deepEqual(verdictOf({ ok: 0.05, cumple: 0.9 }), { verdict: "rejected", reason: "no_usable_data" });
  assert.deepEqual(verdictOf({ ok: 0.9, cumple: 0.55 }), { verdict: "rejected", reason: "not_accomplished" });
  // Si fallan las dos, manda la primera de la tabla (`ok`).
  assert.deepEqual(verdictOf({ ok: 0.05, cumple: 0.1 }), { verdict: "rejected", reason: "no_usable_data" });
});

test("verificación de una acción sin poscondición: `cumple` en duda aprueba con aviso; bajo la zona, rechaza igual", () => {
  assert.deepEqual(verdictOf({ ok: 0.9, cumple: 0.4 }, true), { verdict: "approved", reason: null, unconfirmed: true });
  assert.deepEqual(verdictOf({ ok: 0.9, cumple: 0.4 }), { verdict: "rejected", reason: "not_accomplished" }, "una lectura en duda se rechaza");
  assert.deepEqual(verdictOf({ ok: 0.9, cumple: 0.1 }, true), { verdict: "rejected", reason: "not_accomplished" });
  assert.deepEqual(verdictOf({ ok: 0.05, cumple: 0.4 }, true), { verdict: "rejected", reason: "no_usable_data" }, "sin datos no hay aviso que valga");
});

test("D0: la pregunta `multi` (noul) lleva criterios true y false; `kind` también", () => {
  const { questions } = DECISION_PROMPTS.buildFirstQuery({ request: "hola" });
  const multi = questions.multi;
  assert.equal(multi.type, "noul");
  if (multi.type !== "noul") return;
  assert.ok(multi.criteria !== undefined && multi.criteria.true.length > 0 && multi.criteria.false.length > 0, "criterios true y false");
  assert.match(multi.criteria?.true ?? "", /two or more/i);
  assert.match(multi.criteria?.false ?? "", /exactly one/i);
  assert.equal(questions.kind.type, "choice");
});

test("juez de fragmentos: cada pregunta noul lleva criterios true y false", () => {
  const { questions } = DECISION_PROMPTS.buildFragmentJudge({ need: "¿qué versión?", fragments: ["a", "b"] });
  assert.deepEqual(Object.keys(questions), ["f0", "f1"]);
  for (const q of Object.values(questions)) {
    assert.equal(q.type, "noul");
    if (q.type === "noul") assert.ok(q.criteria !== undefined && q.criteria.true.length > 0 && q.criteria.false.length > 0);
  }
});
