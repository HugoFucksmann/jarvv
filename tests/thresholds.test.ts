/** La tabla de umbrales de decisión (`src/core/thresholds.ts`): coherencia entre los valores y que el código decida con ellos. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { verdictOf, reviewOutcome, VERIFY_APPROVE } from "../src/core/engine/call/verify.ts";
import { sameItem } from "../src/core/engine/task/pendingList.ts";
import { THRESHOLDS } from "../src/core/thresholds.ts";
import { firstQueryKind } from "../src/core/types/firstQuery.ts";

const probabilities = (value: unknown): number[] => (typeof value === "number" ? [value] : value !== null && typeof value === "object" ? Object.values(value).flatMap(probabilities) : []);

test("umbrales: todos son probabilidades (0 a 1) y cerrar una tarea exige más certeza que aprobar un paso", () => {
  for (const p of probabilities(THRESHOLDS)) assert.ok(p > 0 && p <= 1, String(p));
  const { completion, verify } = THRESHOLDS;
  assert.ok(completion.approve > verify.cumple, "un falso «sí» al cerrar deja la tarea incompleta en silencio: más estricto que aprobar un paso");
  assert.ok(completion.incompleteBelow < completion.approve, "la zona de «seguro que falta algo» queda debajo de la de «seguro que está completa»");
  assert.ok(completion.listCoverageClose > completion.approve, "cerrar por cobertura de la lista exige más que el corte de D5");
  assert.ok(THRESHOLDS.reviewSensitive > THRESHOLDS.review, "una acción sensible se revisa con un umbral más estricto");
  assert.ok(verify.ok < verify.cumple, "`ok` separa casi sin errores y tiene el corte más bajo");
});

test("umbrales: la verificación y la revisión aprueban justo en su corte y no por debajo", () => {
  assert.equal(VERIFY_APPROVE.ok, 0.1, "la zona de `ok` acepta (F3c): el corte efectivo es su borde de abajo");
  assert.equal(VERIFY_APPROVE.cumple, THRESHOLDS.verify.cumple);
  const { ok, cumple } = VERIFY_APPROVE;
  assert.equal(verdictOf({ ok, cumple }).verdict, "approved");
  assert.equal(verdictOf({ ok: ok - 0.01, cumple }).verdict, "rejected");
  assert.equal(verdictOf({ ok, cumple: cumple - 0.01 }).verdict, "rejected");

  const at = (approved: number) => ({ review: "approved" as const, probabilities: { approved, args_invalid: 1 - approved } });
  assert.equal(reviewOutcome(at(THRESHOLDS.review)), "approved");
  assert.notEqual(reviewOutcome(at(THRESHOLDS.review - 0.01)), "approved");
  assert.notEqual(reviewOutcome(at(THRESHOLDS.review), true), "approved", "con el umbral estricto no alcanza");
  assert.equal(reviewOutcome(at(THRESHOLDS.reviewSensitive), true), "approved");
});

test("umbrales: D0 distingue charla, varias acciones y una acción por sus cortes", () => {
  const { chat, multi } = THRESHOLDS.firstQuery;
  assert.equal(firstQueryKind(chat, 0), "chat");
  assert.equal(firstQueryKind(chat - 0.01, multi), "multi");
  assert.equal(firstQueryKind(chat - 0.01, multi - 0.01), "single");
  assert.equal(firstQueryKind(undefined, undefined), "single", "sin probabilidades nunca es charla");
});

test("umbrales: dos ítems son el mismo cuando comparten al menos el parecido de la tabla", () => {
  assert.equal(sameItem("Abrir el archivo notas de ventas", "Abrir el archivo notas de ventas ahora"), true);
  assert.equal(sameItem("Crear la carpeta fotos", "Buscar los informes de ventas del año"), false);
});
