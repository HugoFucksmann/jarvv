/** El plan de la tarea (`engine/task/plan.ts`): transiciones sobre la sección `plan` del contexto. Reemplaza a las pruebas de `TaskList`. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { PlanItem } from "../src/core/ctx/index.ts";
import { MAX_REOPENS, Plan } from "../src/core/engine/task/plan.ts";
import type { StepFailureCause } from "../src/core/engine/shared/outcomes.ts";
import { newContext } from "./fixtures.ts";

const fresh = (goals: readonly string[] = []): Plan => {
  const plan = new Plan(newContext("reactive"));
  if (goals.length > 0) plan.seed(goals, "initial");
  return plan;
};

const head = (plan: Plan): PlanItem => {
  const item = plan.head;
  assert.ok(item !== undefined, "el plan no tiene ítem de adelante");
  return item;
};

/** El ítem de adelante corre y falla con `cause`. */
const failHead = (plan: Plan, cause: StepFailureCause, answered = false): PlanItem => {
  const item = head(plan);
  plan.start(item);
  plan.fail(item, cause, answered);
  return item;
};

const doneHead = (plan: Plan): void => {
  const item = head(plan);
  plan.start(item);
  plan.complete(item);
};

test("empieza vacío y pidiendo al modelo; `seed` lo llena sin consultarlo", () => {
  const plan = fresh();
  assert.equal(plan.isEmpty, true);
  assert.equal(plan.needsModel, true);
  plan.seed(["abrir notas"], "literal");
  assert.equal(plan.needsModel, false);
  assert.deepEqual(plan.pending, ["abrir notas"]);
  assert.equal(head(plan).origin.by, "literal");
});

test("un paso que termina bien cumple su ítem; al vaciarse hay que confirmar con el modelo", () => {
  const plan = fresh(["a", "b"]);
  doneHead(plan);
  assert.deepEqual(plan.pending, ["b"]);
  doneHead(plan);
  assert.equal(plan.isEmpty, true);
  plan.askModelToConfirm();
  assert.equal(plan.needsModel, true);
});

test("la reescritura ocupa el lugar del fallido y los de atrás no cambian; el reemplazado apunta al nuevo por `origin.of`", () => {
  const plan = fresh(["buscar el informe", "resumirlo", "guardarlo"]);
  const failed = failHead(plan, "verify_rejected");
  assert.equal(plan.failedItem?.id, failed.id);
  assert.equal(plan.applyReplace(["listar Documentos", "abrir el informe"]), "accepted");
  assert.deepEqual(plan.pending, ["listar Documentos", "abrir el informe", "resumirlo", "guardarlo"]);
  assert.equal(plan.failedItem, undefined);
  const rewrites = plan.items.filter((item) => item.origin.by === "rewrite");
  assert.deepEqual(rewrites.map((item) => item.origin.of), [failed.id, failed.id]);
  assert.equal(plan.items.find((item) => item.id === failed.id)?.state, "replaced");
});

test("una reescritura distinta es un intento nuevo: el ítem puede fallar y reescribirse varias veces", () => {
  const plan = fresh(["abrir el archivo"]);
  failHead(plan, "verify_rejected");
  assert.equal(plan.applyReplace(["buscar el archivo"]), "accepted");
  failHead(plan, "verify_rejected");
  assert.equal(plan.applyReplace(["buscarlo en el escritorio"]), "accepted");
  assert.deepEqual(plan.pending, ["buscarlo en el escritorio"]);
});

test("reescritura vacía: `gave_up`; el fallido cae y, con el veredicto, solo los que lo necesitan", () => {
  const plan = fresh(["descargar el pdf", "resumir el pdf", "abrir la calculadora"]);
  const failed = failHead(plan, "tool_failed");
  assert.equal(plan.applyReplace([]), "gave_up");
  plan.giveUp([true, false]);
  assert.deepEqual(plan.pending, ["abrir la calculadora"]);
  const byGoal = (goal: string) => plan.items.find((item) => item.goal === goal);
  assert.equal(byGoal("descargar el pdf")?.dropReason, "gave_up");
  assert.equal(byGoal("resumir el pdf")?.dropReason, "blocked_by_failed");
  assert.deepEqual(byGoal("resumir el pdf")?.deps, [failed.id]);
  assert.equal(byGoal("abrir la calculadora")?.deps, null);
  assert.equal(plan.droppedByFailure.length, 2);
});

test("sin veredicto de dependencias, caen todos los de atrás (ante la duda, no se ejecutan sin lo que podrían necesitar)", () => {
  const plan = fresh(["a", "b", "c"]);
  failHead(plan, "denied");
  plan.giveUp(null);
  assert.equal(plan.isEmpty, true);
});

test("`identical_rewrite` solo ante igualdad estricta normalizada", () => {
  const plan = fresh(["Abrir el informe."]);
  failHead(plan, "verify_rejected");
  assert.equal(plan.applyReplace(["abrir   el informe"]), "identical_rewrite");
  assert.deepEqual(plan.pending, ["Abrir el informe."], "sin cambios");
  assert.equal(plan.applyReplace(["abrir el informe de ventas"]), "accepted", "parecido no es idéntico");
});

test("tras `tool_failed`, repetir el ítem se acepta UNA vez (`identical_retry`); la segunda cierra", () => {
  const plan = fresh(["leer el archivo"]);
  failHead(plan, "tool_failed");
  assert.equal(plan.applyReplace(["leer el archivo"]), "identical_retry");
  assert.deepEqual(plan.pending, ["leer el archivo"]);
  failHead(plan, "tool_failed");
  assert.equal(plan.applyReplace(["leer el archivo"]), "identical_rewrite");
});

test("el reintento idéntico es solo para fallos corregibles: con otra causa, repetir cierra", () => {
  for (const cause of ["verify_rejected", "call_cap", "repeat_blocked", "denied", "user_rejected"] as const) {
    const plan = fresh(["x"]);
    failHead(plan, cause);
    assert.equal(plan.applyReplace(["x"]), "identical_rewrite", cause);
  }
});

test("tras `review_rejected` en el PRIMER fallo se acepta un reintento idéntico; si una reescritura ya falló, cierra", () => {
  const first = fresh(["mover la foto"]);
  failHead(first, "review_rejected");
  assert.equal(first.applyReplace(["mover la foto"]), "identical_retry");

  const later = fresh(["mover la foto"]);
  failHead(later, "verify_rejected");
  later.applyReplace(["mover la foto a Imágenes"]);
  failHead(later, "review_rejected");
  assert.equal(later.applyReplace(["mover la foto a Imágenes"]), "identical_rewrite");
});

test("cada ítem tiene su propio reintento idéntico", () => {
  const plan = fresh(["a", "b"]);
  failHead(plan, "tool_failed");
  assert.equal(plan.applyReplace(["a"]), "identical_retry");
  doneHead(plan);
  failHead(plan, "tool_failed");
  assert.equal(plan.applyReplace(["b"]), "identical_retry");
});

test("con respuesta del usuario tras el fallo, repetir es un reintento (una vez) y no gasta el de `tool_failed`", () => {
  const plan = fresh(["Editar el PDF"]);
  failHead(plan, "repeat_blocked");
  assert.equal(plan.applyReplace(["Editar el PDF"]), "identical_rewrite", "sin respuesta, la causa no admite reintento");

  const answered = fresh(["Editar el PDF"]);
  failHead(answered, "repeat_blocked", true);
  assert.equal(answered.applyReplace(["Editar el PDF"]), "identical_retry");
  failHead(answered, "repeat_blocked");
  assert.equal(answered.applyReplace(["Editar el PDF"]), "identical_rewrite", "la respuesta se consumió");

  const mixed = fresh(["Leer el archivo"]);
  failHead(mixed, "repeat_blocked", true);
  assert.equal(mixed.applyReplace(["Leer el archivo"]), "identical_retry");
  failHead(mixed, "tool_failed");
  assert.equal(mixed.applyReplace(["Leer el archivo"]), "identical_retry", "el reintento por respuesta no gastó el de tool_failed");
});

test("guarda de texto vacío: ítems sin letras ni números no colisionan como reescritura idéntica", () => {
  const plan = fresh(["¿?"]);
  failHead(plan, "verify_rejected");
  assert.equal(plan.applyReplace(["¡!"]), "accepted");
});

test("la primera lista conserva ítems distintos que comparten el lugar; solo quita lo literalmente repetido", () => {
  const plan = fresh();
  plan.acceptModelList(["pasajes a Mendoza", "hospedaje en Mendoza", "pasajes a Mendoza"], false);
  assert.deepEqual(plan.pending, ["pasajes a Mendoza", "hospedaje en Mendoza"]);
  assert.ok(plan.items.every((item) => item.origin.by === "initial"));
});

test("la confirmación no vuelve a agregar un ítem ya cumplido; lo que falta entra con `origin: missing`", () => {
  const plan = fresh(["buscar el clima"]);
  doneHead(plan);
  plan.acceptModelList(["buscar el clima", "crear notas.txt con el pronóstico"], false);
  assert.deepEqual(plan.pending, ["crear notas.txt con el pronóstico"]);
  assert.equal(head(plan).origin.by, "missing");
});

test("reapertura: si D5 dice con seguridad que falta algo y la lista queda vacía solo por parecerse a lo cumplido, se ejecuta lo propuesto, hasta MAX_REOPENS veces", () => {
  const plan = fresh(["buscar el clima de Córdoba"]);
  doneHead(plan);
  for (let i = 0; i < MAX_REOPENS; i++) {
    const added = plan.acceptModelList([`buscar el clima de Córdoba ${i === 0 ? "hoy" : "mañana"}`], true);
    assert.equal(added.length, 1, `reapertura ${i + 1}`);
    doneHead(plan);
  }
  assert.equal(plan.acceptModelList(["buscar el clima de Córdoba el lunes"], true).length, 0, "sin reaperturas");
  assert.equal(plan.canReopen, false);
});

test("`reopenWith` agrega ítems de plantilla y comparte el tope de reaperturas", () => {
  const plan = fresh(["a"]);
  doneHead(plan);
  assert.equal(plan.reopenWith(["b"], "requirements").length, 1);
  assert.equal(head(plan).origin.rule, "requirements");
  doneHead(plan);
  assert.equal(plan.reopenWith(["c"], "requirements").length, 1);
  doneHead(plan);
  assert.deepEqual(plan.reopenWith(["d"], "requirements"), []);
});

test("revisión del usuario: lo quitado cae como `user_removed`, lo nuevo entra como `user` y el orden es el suyo", () => {
  const plan = fresh();
  plan.acceptModelList(["a", "b", "c"], false);
  plan.applyUserReview(["c", "nuevo", "a"]);
  assert.deepEqual(plan.pending, ["c", "nuevo", "a"]);
  assert.equal(plan.items.find((item) => item.goal === "b")?.dropReason, "user_removed");
  assert.equal(plan.items.find((item) => item.goal === "nuevo")?.origin.by, "user");
  assert.equal(plan.droppedByFailure.length, 0, "lo que quitó el usuario no deja la tarea parcial");
});
