/** Niveles más flojos con el diario (rediseño F3c, doc 07 §6 y doc 04 §4): rojo → amarillo con cobertura completa y D3 en duda aprueba lo reversible. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { UndoPlan } from "../src/core/journal/types.ts";
import { reviewOutcome } from "../src/core/engine/call/verify.ts";
import { journaledTier } from "../src/core/policy/tiers.ts";
import type { UserEnvironment } from "../src/core/environment.ts";

const ENV: UserEnvironment = { platform: "windows", home: "C:\\Users\\Ana", desktop: "C:\\Users\\Ana\\Desktop", documents: "C:\\Users\\Ana\\Documents" };
const canon = (p: string): string => p.replace(/\//g, "\\").replace(/\\+$/, "");
const plan = (coverage: UndoPlan["coverage"], ...paths: string[]): UndoPlan => ({ coverage, targets: paths.map((p) => ({ kind: "path", path: p, role: "replace" })) });

test("diario: pisar o borrar algo del usuario con cobertura completa baja de rojo a amarillo", () => {
  assert.equal(journaledTier("write_file", "red", plan("full", "C:\\Users\\Ana\\Documents\\notas.txt"), ENV, canon), "yellow");
  assert.equal(journaledTier("delete_file", "red", plan("full", "C:\\Users\\Ana\\Desktop\\viejo"), ENV, canon), "yellow");
  assert.equal(
    journaledTier("move_file", "red", { coverage: "full", targets: [{ kind: "move", from: "C:\\Users\\Ana\\a.txt", to: "C:\\Users\\Ana\\Documents\\a.txt" }] }, ENV, canon),
    "yellow",
  );
});

test("diario: no baja sin cobertura completa, fuera de las carpetas del usuario, sobre una carpeta raíz ni en herramientas que no son de archivos", () => {
  assert.equal(journaledTier("write_file", "red", plan("partial", "C:\\Users\\Ana\\Documents\\grande.bin"), ENV, canon), "red");
  assert.equal(journaledTier("write_file", "red", null, ENV, canon), "red", "sin diario");
  assert.equal(journaledTier("delete_file", "red", plan("full", "C:\\Windows\\System32\\x.dll"), ENV, canon), "red");
  assert.equal(journaledTier("delete_file", "red", plan("full", "C:\\Users\\Ana\\Desktop"), ENV, canon), "red", "borrar el Escritorio entero sigue preguntando");
  assert.equal(journaledTier("run_command", "red", plan("full", "C:\\Users\\Ana\\x.txt"), ENV, canon), "red");
  assert.equal(journaledTier("pc_settings", "yellow", plan("full"), ENV, canon), "yellow", "solo baja el rojo");
  assert.equal(journaledTier("write_file", "green", plan("full", "C:\\Users\\Ana\\n.txt"), ENV, canon), "green");
});

const review = (approved: number) => ({ review: "args_invalid" as const, probabilities: { approved, args_invalid: 1 - approved } });

test("D3: en su zona de duda aprueba si la escritura es reversible; bajo la zona rechaza igual", () => {
  assert.equal(reviewOutcome(review(0.5)), "args_invalid", "en duda y sin diario: rechaza, como antes");
  assert.equal(reviewOutcome(review(0.5), false, true), "approved");
  assert.equal(reviewOutcome(review(0.62), true, true), "approved", "estricta: su zona llega hasta 0,65");
  assert.equal(reviewOutcome(review(0.3), false, true), "args_invalid", "bajo 0,4 no hay duda: rechaza");
  assert.equal(reviewOutcome(review(0.7)), "approved");
});
