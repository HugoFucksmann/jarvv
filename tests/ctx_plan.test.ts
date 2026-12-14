/** Sección `plan` del contexto (v3): alta, transiciones, invariantes, pasos con `itemId` y lectura de snapshots v2. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ContextError, create } from "../src/core/ctx/index.ts";
import type { PlanItem, Step } from "../src/core/ctx/index.ts";
import { newContext } from "./fixtures.ts";

const LIMITS = { now: () => 0, summaryMax: 2500, argsStringMax: 2000, factValueMax: 500, jsonMaxDepth: 6 };
const initial = { by: "initial", of: null, rule: null } as const;

const addItem = (ctx: ReturnType<typeof newContext>, goal: string, order: number): string =>
  ctx.apply({ op: "add", target: "plan", value: { goal, origin: initial, order } }).ids[0];

const item = (ctx: ReturnType<typeof newContext>, id: string): PlanItem => ctx.get(id) as PlanItem;
const stepOf = (ctx: ReturnType<typeof newContext>, id: string): Step => ctx.get(id) as Step;

const rejects = (fn: () => unknown, code?: string): void => {
  assert.throws(fn, (e: unknown) => e instanceof ContextError && (code === undefined || e.code === code));
};

test("un ítem nace pending con id i<n>, sin deps ni dropReason", () => {
  const ctx = newContext("reactive");
  const id = addItem(ctx, "buscar el informe", 0);
  assert.equal(id, "i1");
  const created = item(ctx, id);
  assert.equal(created.state, "pending");
  assert.equal(created.deps, null);
  assert.equal(created.dropReason, null);
  assert.equal(created.kind, null);
});

test("transiciones: pending → running → failed → replaced, y la reescritura apunta al reemplazado", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "abrir el archivo", 0);
  ctx.apply({ op: "update", target: i1, value: { state: "running" } });
  const step = ctx.apply({ op: "add", target: "steps", value: { instruction: "abrir el archivo", itemId: i1 } }).ids[0];
  assert.equal(stepOf(ctx, step).itemId, i1);
  ctx.apply({ op: "update", target: i1, value: { state: "failed" } });
  const [i2] = ctx.apply([
    { op: "add", target: "plan", value: { goal: "buscar el archivo primero", origin: { by: "rewrite", of: i1, rule: null }, order: 0 } },
    { op: "update", target: i1, value: { state: "replaced" } },
  ]).ids;
  assert.equal(item(ctx, i2).origin.of, i1);
  rejects(() => ctx.apply({ op: "update", target: i1, value: { state: "pending" } }), "not_mutable");
});

test("transiciones no permitidas y estados finales", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "a", 0);
  rejects(() => ctx.apply({ op: "update", target: i1, value: { state: "done" } }), "transition");
  ctx.apply({ op: "update", target: i1, value: { state: "running" } });
  ctx.apply({ op: "update", target: i1, value: { state: "done" } });
  rejects(() => ctx.apply({ op: "update", target: i1, value: { kind: "act" } }), "not_mutable");
});

test("goal y origin no son mutables", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "a", 0);
  rejects(() => ctx.apply({ op: "update", target: i1, value: { goal: "b" } as never }), "not_mutable");
  rejects(() => ctx.apply({ op: "update", target: i1, value: { origin: initial } as never }), "not_mutable");
});

test("como máximo un ítem running", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "a", 0);
  const i2 = addItem(ctx, "b", 1);
  ctx.apply({ op: "update", target: i1, value: { state: "running" } });
  rejects(() => ctx.apply({ op: "update", target: i2, value: { state: "running" } }), "invariant");
});

test("dropped va siempre con dropReason, y dropReason solo con dropped", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "a", 0);
  rejects(() => ctx.apply({ op: "update", target: i1, value: { state: "dropped" } }), "invariant");
  rejects(() => ctx.apply({ op: "update", target: i1, value: { dropReason: "gave_up" } }), "invariant");
  ctx.apply({ op: "update", target: i1, value: { state: "dropped", dropReason: "user_removed" } });
  assert.equal(item(ctx, i1).dropReason, "user_removed");
});

test("deps y referencias a ítems que no existen se rechazan", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "a", 0);
  rejects(() => ctx.apply({ op: "update", target: i1, value: { deps: ["i9"] } }));
  rejects(() => ctx.apply({ op: "add", target: "steps", value: { instruction: "x", itemId: "i9" } }));
  rejects(() => ctx.apply({ op: "add", target: "plan", value: { goal: "c", origin: { by: "rewrite", of: "i9", rule: null }, order: 0 } }));
  const i2 = addItem(ctx, "b", 1);
  ctx.apply({ op: "update", target: i2, value: { deps: [i1] } });
  assert.deepEqual(item(ctx, i2).deps, [i1]);
});

test("un paso sin itemId (log anterior a la v3) se guarda con itemId null", () => {
  const ctx = newContext("reactive");
  const s1 = ctx.apply({ op: "add", target: "steps", value: { instruction: "paso" } }).ids[0];
  assert.equal(stepOf(ctx, s1).itemId, null);
});

test("el snapshot v3 con plan se reconstruye idéntico, y uno v2 se lee sin plan", () => {
  const ctx = newContext("reactive");
  const i1 = addItem(ctx, "a", 0);
  addItem(ctx, "b", 1);
  ctx.apply({ op: "update", target: i1, value: { state: "running", kind: "gather" } });
  ctx.apply({ op: "add", target: "steps", value: { instruction: "a", itemId: i1 } });
  const snapshot = ctx.snapshot();
  assert.equal(snapshot.v, 3);
  const copy = create.fromSnapshot(JSON.parse(JSON.stringify(snapshot)), LIMITS);
  assert.deepEqual(copy.snapshot(), snapshot);

  const v2 = JSON.parse(JSON.stringify(snapshot));
  v2.v = 2;
  delete v2.plan;
  for (const step of v2.steps) delete step.itemId;
  const old = create.fromSnapshot(v2, LIMITS);
  assert.deepEqual(old.snapshot().plan, []);
  assert.equal(old.snapshot().steps[0].itemId, null);
});
