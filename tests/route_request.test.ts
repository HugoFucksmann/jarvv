/**
 * Decisión 1 ve la solicitud del usuario (reactivo): el paso (primer pendiente) puede haber perdido lo que el usuario dijo sobre dónde o cómo hacerlo.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { BUDGET } from "../src/core/budget.ts";
import { routeInput, routeViewOptions } from "../src/core/engine/shared/decisionInputs.ts";
import { DECISION_PROMPTS, ROUTE_HEADER, ROUTE_OBJECTS, ROUTE_QUESTION, briefDone } from "../src/core/models/prompts/decision.ts";
import { buildContext, newContext } from "./fixtures.ts";

import { EXECUTABLE_ROUTES } from "../src/core/types/routes.ts";

const ROUTES = ["files_read", "terminal"] as const;

test("la vista forRoute lleva la solicitud, en cualquier modo", () => {
  const request = "Busca los informes de ventas y guarda un resumen en resumen.txt";
  for (const mode of ["reactive", "deliberative"] as const) assert.equal(newContext(mode).view.forRoute(routeViewOptions()).request, request);
});

test("Decisión 1 (reactivo): el estado lleva el encabezado, la solicitud como contexto y termina en el paso actual; la pregunta es la de dónde correr", () => {
  const ctx = newContext("reactive");
  ctx.apply({ op: "add", target: "steps", value: { instruction: "Crear el directorio C:\\Temp\\rc_a" } });
  const input = routeInput(ctx.view.forRoute(routeViewOptions()), { routes: ROUTES });
  const { state, questions } = DECISION_PROMPTS.buildRouteChoice(input);

  const lines = state.split("\n");
  assert.equal(lines[0], ROUTE_HEADER);
  assert.equal(lines[1], "Full request (background only): Busca los informes de ventas y guarda un resumen en resumen.txt");
  assert.equal(lines.at(-1), "Current step (route THIS step): Crear el directorio C:\\Temp\\rc_a");
  assert.equal(questions.route.instructions, ROUTE_QUESTION);
  assert.match(ROUTE_QUESTION, /^Where should this step run\?/);
  assert.deepEqual(Object.keys((questions.route as { criteria: Record<string, string> }).criteria), [...ROUTES]);
});

test("Decisión 1 (reactivo): sin intentos, entrada del usuario ni entorno en el estado; el aviso de fallo va en la opción", () => {
  const ctx = buildContext("step_failed");
  const input = routeInput(ctx.view.forRoute(routeViewOptions()), { routes: ROUTES });
  const { state, questions } = DECISION_PROMPTS.buildRouteChoice(input);
  for (const title of ["Attempts not approved", "User input", "Environment"]) assert.ok(!state.includes(title), title);
  const criteria = (questions.route as { criteria: Record<string, string> }).criteria;
  assert.ok(Object.values(criteria).some((d) => d.endsWith("[the last attempt on this route failed]")) || input.attempts.length === 0);
});

test("Decisión 1: cada opción de ruta se describe por el objeto sobre el que actúa el paso, para todas las rutas ejecutables", () => {
  assert.deepEqual(Object.keys(ROUTE_OBJECTS).sort(), [...EXECUTABLE_ROUTES].sort());
  const criteria = (DECISION_PROMPTS.buildRouteChoice(routeInput(newContext("reactive").view.forRoute(routeViewOptions()), { routes: EXECUTABLE_ROUTES })).questions.route as { criteria: Record<string, string> }).criteria;
  for (const route of EXECUTABLE_ROUTES) assert.equal(criteria[route], ROUTE_OBJECTS[route]);
});

test("Decisión 1: lo ya hecho es una lista breve de ruta/herramienta tomada de las líneas reales del adaptador, sin repetir", () => {
  const ctx = buildContext("closed");
  const input = routeInput(ctx.view.forRoute(routeViewOptions()), { routes: ROUTES });
  const brief = briefDone(input.done);
  assert.ok(input.done.length > 0, "el contexto de prueba debe traer llamadas hechas");
  assert.ok(brief.length > 0, "se debe poder leer ruta/herramienta de las líneas del adaptador");
  for (const item of brief) assert.match(item, /^[a-z_]+\/[a-z_]+$/);
  assert.equal(new Set(brief).size, brief.length);
  assert.deepEqual(briefDone(["c1 s1 files_write/write_file write ok verdict=approved", "c2 s2 web/web_search read ok verdict=approved", "c3 s3 files_write/write_file write ok verdict=approved"]), ["web/web_search", "files_write/write_file"]);
  assert.equal(briefDone(Array.from({ length: 8 }, (_, i) => `c${i} s1 files_read/tool${String.fromCharCode(97 + i)} read ok`)).length, 5);
});

test("Decisión 1: la solicitud larga se recorta al tope de Decisión 1 y se pone en una línea", () => {
  const ctx = newContext("reactive");
  const long = ctx.task.request.repeat(100);
  const input = routeInput({ ...ctx.view.forRoute(routeViewOptions()), request: `${long}\nsegunda línea` }, { routes: ROUTES });
  assert.ok(input.request !== null && input.request !== undefined);
  assert.ok(input.request.length <= BUDGET.caps.routeRequest + 20, `longitud ${input.request.length}`);
  assert.ok(!input.request.includes("\n"));
});
