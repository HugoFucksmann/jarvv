/**
 * Coherencia de los efectos que declara cada herramienta del catálogo (`core/tools/catalog/effects.ts`).
 *
 * El nivel de aprobación, la poscondición de disco, el destino de lo que escribe y las reglas de peligro viven en la entrada de cada herramienta: `define.ts` exige `tier` y
 * `disk` a toda herramienta que modifica el sistema y no compila sin ellos. Estas pruebas son la segunda comprobación, en tiempo de ejecución, por si un tipo se esquiva con un molde.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { SYSTEM_TOOL_MANIFEST, isPathWriteTool } from "../src/core/tools/manifest.ts";

/** Herramientas que ofrece el motor y modifican el sistema (no las internas de una tool compuesta). */
const mutating = SYSTEM_TOOL_MANIFEST.filter((d) => d.policy.mutates && d.internal !== true);

test("el catálogo no repite nombres entre servidores (el nivel, la poscondición y el destino se consultan por nombre)", () => {
  const names = SYSTEM_TOOL_MANIFEST.map((d) => d.name);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});

test("toda herramienta que modifica el sistema declara su regla de nivel", () => {
  const missing = mutating.filter((d) => typeof d.effects?.tier !== "function").map((d) => d.name);
  assert.deepEqual(missing, [], "declarar `effects.tier` en su entrada del catálogo (sin él rige el amarillo por omisión)");
});

test("toda herramienta que modifica el sistema declara su poscondición de disco o `none` si no deja nada que mirar", () => {
  const missing = mutating.filter((d) => typeof d.effects?.disk !== "function" && d.effects?.disk !== "none").map((d) => d.name);
  assert.deepEqual(missing, [], "declarar `effects.disk` en su entrada del catálogo: una función, o 'none' si no deja nada que mirar en el disco");
});

test("las herramientas de lectura no declaran nivel, poscondición, destino ni reglas de peligro", () => {
  for (const d of SYSTEM_TOOL_MANIFEST) {
    if (d.policy.mutates) continue;
    const effects = d.effects ?? {};
    for (const key of ["tier", "disk", "writes", "danger"] as const) assert.equal(effects[key], undefined, `${d.name}: es de solo lectura y declara '${key}'`);
  }
});

test("toda herramienta que escribe en una ruta (`writes`) modifica el sistema según el catálogo y tiene poscondición de disco", () => {
  for (const d of SYSTEM_TOOL_MANIFEST) {
    if (!isPathWriteTool(d.name)) continue;
    assert.equal(d.policy.mutates, true, `${d.name}: declara destino de escritura pero el catálogo no la marca como modificadora`);
    assert.equal(typeof d.effects?.disk, "function", `${d.name}: escribe en una ruta y no tiene poscondición de disco`);
  }
});
