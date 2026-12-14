/** Tabla de puntos de decisión (`src/core/decisionPoints.ts`): zonas bien formadas y, mientras ninguna fase cambie una acción de la zona de duda, las mismas decisiones que el corte único de antes. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { accepts, DECISION_POINTS, type DecisionPointId, judge, zoneOf } from "../src/core/decisionPoints.ts";

const POINTS = Object.keys(DECISION_POINTS) as DecisionPointId[];
const GRID = Array.from({ length: 101 }, (_, i) => i / 100);

test("cada punto tiene zonas en (0, 1] con reject <= accept", () => {
  for (const id of POINTS) {
    const { accept, reject } = DECISION_POINTS[id].zones;
    assert.ok(accept > 0 && accept <= 1, `${id}: accept ${accept}`);
    assert.ok(reject > 0 && reject <= accept, `${id}: reject ${reject} > accept ${accept}`);
  }
});

test("cada punto acepta exactamente desde su corte efectivo: el de aceptación, o el borde de abajo si su zona de duda acepta (F3c: `verify_ok`)", () => {
  for (const id of POINTS) {
    const { zones, inBand } = DECISION_POINTS[id];
    const cut = inBand.kind === "side" && inBand.value === "accept" ? zones.reject : zones.accept;
    for (const p of GRID) assert.equal(accepts(id, p), p >= cut, `${id} con p=${p}`);
  }
  assert.equal(accepts("verify_ok", 0.15), true, "F3c: `ok` en duda acepta");
});

test("zonas: accept desde el corte, reject por debajo de `reject`, band en el medio", () => {
  assert.equal(zoneOf("verify_cumple", 0.6), "accept");
  assert.equal(zoneOf("verify_cumple", 0.59), "band");
  assert.equal(zoneOf("verify_cumple", 0.2), "band");
  assert.equal(zoneOf("verify_cumple", 0.19), "reject");
  assert.equal(zoneOf("continuation", 0.29), "reject", "un corte sin zona de duda no tiene band");
  assert.equal(zoneOf("continuation", 0.3), "accept");
});

test("en la zona de duda el veredicto dice qué acción rigió", () => {
  const v = judge("completion", 0.5);
  assert.equal(v.zone, "band");
  assert.equal(v.accepted, false);
  assert.deepEqual(v.band, { kind: "escalate" });
  assert.equal(judge("completion", 0.8).band, null);
});

test("una probabilidad que no es un número finito se rechaza en todos los puntos", () => {
  for (const id of POINTS) {
    assert.equal(zoneOf(id, Number.NaN), "reject", id);
    assert.equal(accepts(id, Number.POSITIVE_INFINITY), false, id);
  }
});

test("D5 rechaza (seguro de que falta algo) por debajo de `incompleteBelow`", () => {
  assert.equal(zoneOf("completion", 0.24), "reject");
  assert.equal(zoneOf("completion", 0.25), "band");
});
