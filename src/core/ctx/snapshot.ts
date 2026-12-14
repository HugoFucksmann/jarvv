/**
 * Snapshot y carga.
 *
 * `cloneData` es el snapshot: una copia profunda en JSON plano. `parseSnapshot` valida un snapshot de arriba abajo con
 * las mismas reglas que `apply` (campos, tipos, vocabularios, referencias, estado terminal por motivo, invariantes)
 * y rechaza con `snapshot_version` los que traen un `v` distinto.
 */

import { assertFinalState } from "./closure.ts";
import { ContextError, violation } from "./errors.ts";
import { makeId, parseId } from "./ids.ts";
import { cloneJson, deepFreeze, isPlainObject, jsonProblem } from "./json.ts";
import {
  CONTEXT_VERSION,
  DROP_REASONS,
  ITEM_STATES,
  SECTION_NAMES,
  STEP_STATES,
  STOP_REASONS,
  TASK_MODES,
  TASK_STATES,
} from "./types.ts";
import type {
  Call,
  CallVerdict,
  ContextData,
  ContextLimits,
  ErrorEntry,
  Fact,
  JsonValue,
  PlanItem,
  RecalledEntry,
  Ref,
  SectionName,
  Step,
  TaskInfo,
  VerdictReason,
} from "./types.ts";
import {
  assertVerifiable,
  checkCallInput,
  checkCallPatch,
  checkErrorInput,
  checkFactInput,
  checkFactKey,
  checkRecalledInput,
  checkRefInput,
  checkResultInput,
  checkPlanItemInput,
  checkPlanItemPatch,
  checkStepInput,
  ensureKeys,
  ensureObject,
  nullableOneOf,
  oneOf,
  reqText,
} from "./validate.ts";
import type { CheckEnv } from "./validate.ts";

/** `ctx.snapshot()`: copia profunda en JSON plano; no comparte nada con el contexto vivo. */
export function cloneData(data: ContextData): ContextData {
  return cloneJson(data as unknown as JsonValue) as unknown as ContextData;
}

/** Valida un snapshot y devuelve los datos listos para usar (elementos congelados). */
export function parseSnapshot(raw: unknown, limits: ContextLimits): ContextData {
  if (!isPlainObject(raw)) throw new ContextError("snapshot_invalid", null, "el snapshot debe ser un objeto JSON plano");
  // La v2 (sin plan; pasos sin `itemId`) se sigue leyendo: es la de las tareas anteriores al plan.
  if (raw.v !== CONTEXT_VERSION && raw.v !== 2) {
    throw new ContextError("snapshot_version", null, `el snapshot es de la versión ${JSON.stringify(raw.v)}; este contexto lee la v2 y la v${CONTEXT_VERSION}`);
  }
  try {
    return parseBody(raw, limits);
  } catch (error) {
    if (error instanceof ContextError) throw new ContextError("snapshot_invalid", null, error.detail);
    throw error;
  }
}

function finiteNumber(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) violation("invalid_value", 3, `${what} debe ser un número finito`);
  return value;
}

/** Cada sección es un arreglo de objetos cuyos ids son `<prefijo>1`, `<prefijo>2`... en orden (nada se borra ni renumera). */
function elementsOf(raw: unknown, section: SectionName): Record<string, unknown>[] {
  if (!Array.isArray(raw)) violation("invalid_value", 3, `\`${section}\` debe ser un arreglo`);
  return raw.map((item: unknown, index: number) => {
    const element = ensureObject(item, `${section}[${index}]`);
    const expected = makeId(section, index);
    if (element.id !== expected) violation("invalid_value", 3, `${section}[${index}].id debe ser "${expected}"`);
    return element;
  });
}

type Elements = Record<string, unknown>[];

function parseTask(rawTask: unknown): TaskInfo {
  const t = ensureObject(rawTask, "task");
  ensureKeys(t, ["id", "mode", "request", "state", "stopReason", "startedAt"], [], "task");
  const mode = oneOf(t.mode, TASK_MODES, "task.mode");
  const state = oneOf(t.state, TASK_STATES, "task.state");
  const stopReason = nullableOneOf(t.stopReason, STOP_REASONS, "task.stopReason");
  return deepFreeze({
    id: reqText(t.id, "task.id"),
    mode,
    request: reqText(t.request, "task.request"),
    state,
    stopReason,
    startedAt: finiteNumber(t.startedAt, "task.startedAt"),
  });
}

function parseSteps(elements: Elements, lookup: CheckEnv): Step[] {
  return elements.map((el, i) => {
    ensureKeys(el, ["id", "at", "instruction", "state"], ["itemId"], "step");
    const v = checkStepInput({ instruction: el.instruction, itemId: el.itemId ?? null }, lookup);
    return deepFreeze({ id: makeId("steps", i), at: finiteNumber(el.at, "step.at"), instruction: v.instruction, itemId: v.itemId ?? null, state: oneOf(el.state, STEP_STATES, "step.state") });
  });
}

function parsePlan(elements: Elements, lookup: CheckEnv): PlanItem[] {
  const plan = elements.map((el, i) => {
    ensureKeys(el, ["id", "at", "goal", "origin", "kind", "deps", "state", "order", "dropReason"], [], "plan");
    const v = checkPlanItemInput({ goal: el.goal, origin: el.origin, order: el.order, kind: el.kind }, lookup);
    const patch = checkPlanItemPatch({ deps: el.deps, dropReason: el.dropReason }, lookup);
    return deepFreeze({
      id: makeId("plan", i),
      at: finiteNumber(el.at, "plan.at"),
      goal: v.goal,
      origin: v.origin,
      kind: v.kind,
      deps: patch.deps ?? null,
      state: oneOf(el.state, ITEM_STATES, "plan.state"),
      order: v.order,
      dropReason: patch.dropReason === undefined ? null : patch.dropReason,
    });
  });
  if (plan.filter((item) => item.state === "running").length > 1) violation("invariant", 6, "hay más de un ítem `running` en el plan");
  for (const item of plan) {
    if ((item.state === "dropped") !== (item.dropReason !== null)) violation("invariant", 6, `ítem ${item.id}: \`dropReason\` va solo y siempre con \`dropped\``);
    if (item.dropReason !== null && !DROP_REASONS.includes(item.dropReason)) violation("invalid_value", 3, `ítem ${item.id}: dropReason desconocido`);
  }
  return plan;
}

function parseCalls(elements: Elements, lookup: CheckEnv): Call[] {
  return elements.map((el, i) => {
    ensureKeys(el, ["id", "stepId", "at", "route", "tool", "kind", "args", "sig", "status", "verdict", "reason", "summary", "ref"], ["taint", "argTaint", "undo"], "call");
    const v = checkCallInput(
      { stepId: el.stepId, route: el.route, tool: el.tool, kind: el.kind, args: el.args, sig: el.sig, status: el.status, summary: el.summary, ref: el.ref, taint: el.taint ?? null, argTaint: el.argTaint ?? null, undo: el.undo ?? null },
      lookup,
    );
    const id = makeId("calls", i);
    let verdict: CallVerdict | null = null;
    let reason: VerdictReason | null = null;
    if (el.verdict === null) {
      if (el.reason !== null) violation("invalid_value", 3, `${id}: \`reason\` solo existe con \`rejected\``);
    } else {
      const patch = checkCallPatch({ verdict: el.verdict, reason: el.reason });
      assertVerifiable(id, v.status);
      verdict = patch.verdict;
      reason = patch.reason;
    }
    return deepFreeze({
      id,
      stepId: v.stepId,
      at: finiteNumber(el.at, "call.at"),
      route: v.route,
      tool: v.tool,
      kind: v.kind,
      args: v.args,
      sig: v.sig,
      status: v.status,
      verdict,
      reason,
      summary: v.summary,
      ref: v.ref,
      taint: v.taint ?? null,
      argTaint: v.argTaint ?? null,
      undo: v.undo ?? null,
    });
  });
}

function parseErrors(elements: Elements, lookup: CheckEnv): ErrorEntry[] {
  return elements.map((el, i) => {
    ensureKeys(el, ["id", "stepId", "at", "kind"], [], "error");
    const v = checkErrorInput({ stepId: el.stepId, kind: el.kind }, lookup);
    return deepFreeze({ id: makeId("errors", i), stepId: v.stepId, at: finiteNumber(el.at, "error.at"), kind: v.kind });
  });
}

function parseRefs(elements: Elements, lookup: CheckEnv): Ref[] {
  return elements.map((el, i) => {
    ensureKeys(el, ["id", "stepId", "at", "label", "size", "where"], [], "ref");
    const v = checkRefInput({ stepId: el.stepId, label: el.label, size: el.size, where: el.where }, lookup);
    return deepFreeze({ id: makeId("refs", i), stepId: v.stepId, at: finiteNumber(el.at, "ref.at"), label: v.label, size: v.size, where: v.where });
  });
}

function parseRecalled(elements: Elements, lookup: CheckEnv): RecalledEntry[] {
  const seen = new Set<string>();
  return elements.map((el, i) => {
    ensureKeys(el, ["id", "at", "stepId", "source", "key", "value", "from"], [], "recalled");
    const v = checkRecalledInput({ stepId: el.stepId, source: el.source, key: el.key, value: el.value, from: el.from }, lookup);
    const dedupKey = `${v.source}\u0000${v.key}`;
    if (seen.has(dedupKey)) {
      violation("invariant", 6, `invariante: clave duplicada en recalled para fuente "${v.source}": "${v.key}"`);
    }
    seen.add(dedupKey);
    return deepFreeze({
      id: makeId("recalled", i),
      at: finiteNumber(el.at, "recalled.at"),
      stepId: v.stepId,
      source: v.source,
      key: v.key,
      value: v.value,
      from: v.from,
    });
  });
}

function parseFacts(rawFacts: unknown, lookup: CheckEnv): { [key: string]: Fact } {
  const entries = ensureObject(rawFacts, "facts");
  const facts: { [key: string]: Fact } = {};
  for (const key of Object.keys(entries)) {
    checkFactKey(key);
    const f = ensureObject(entries[key], `facts.${key}`);
    ensureKeys(f, ["value", "stepId", "at"], [], `facts.${key}`);
    const v = checkFactInput({ value: f.value, stepId: f.stepId }, lookup);
    facts[key] = deepFreeze({ value: v.value, stepId: v.stepId, at: finiteNumber(f.at, `facts.${key}.at`) });
  }
  return facts;
}

/** Consistencia entre secciones: un solo paso `running` y estado terminal por motivo. */
function assertConsistent(task: TaskInfo, steps: readonly Step[], calls: readonly Call[]): void {
  const running = steps.filter((s) => s.state === "running").length;
  if (running > 1) violation("invariant", 6, `hay ${running} pasos \`running\``);

  if (task.state === "running") {
    if (task.stopReason !== null) violation("finish_table", 6, "una tarea `running` no lleva `stopReason`");
  } else {
    assertFinalState(task.state, task.stopReason, calls);
  }
}

function parseBody(raw: Record<string, unknown>, limits: ContextLimits): ContextData {
  ensureKeys(raw, ["v", "task", "steps", "calls", "errors", "facts", "refs", "recalled", "result"], ["plan"], "snapshot");
  // Raíz → sección → elemento → args: tres niveles más que la profundidad permitida a un valor JSON.
  const problem = jsonProblem(raw, { maxDepth: limits.jsonMaxDepth + 3, maxString: null });
  if (problem) violation("invalid_value", 3, `snapshot${problem.path.slice(1)}: ${problem.detail}`);

  const task = parseTask(raw.task);

  // Ids en orden y tamaños, antes de resolver referencias.
  const [rawSteps, rawCalls, rawErrors, rawRefs, rawRecalled, rawPlan] = SECTION_NAMES.map((section) =>
    section === "plan" && raw.plan === undefined ? [] : elementsOf(raw[section], section),
  );
  const sizes = { steps: rawSteps.length, refs: rawRefs.length, plan: rawPlan.length };
  const inRange = (section: "steps" | "refs" | "plan", id: string): boolean => {
    const parsed = parseId(id);
    return parsed !== null && parsed.section === section && parsed.index < sizes[section];
  };
  const lookup: CheckEnv = {
    limits,
    hasStep: (id) => inRange("steps", id),
    hasRef: (id) => inRange("refs", id),
    hasItem: (id) => inRange("plan", id),
  };

  const plan = parsePlan(rawPlan, lookup);
  const steps = parseSteps(rawSteps, lookup);
  const calls = parseCalls(rawCalls, lookup);
  const errors = parseErrors(rawErrors, lookup);
  const refs = parseRefs(rawRefs, lookup);
  const recalled = parseRecalled(rawRecalled, lookup);
  const facts = parseFacts(raw.facts, lookup);
  const result = raw.result === null ? null : deepFreeze(checkResultInput(raw.result));

  assertConsistent(task, steps, calls);

  return { v: CONTEXT_VERSION, task, steps, calls, errors, facts, refs, recalled, plan, result };
}
