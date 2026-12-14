/**
 * Validación a nivel de campo (reglas 2, 3, 5 y 7). Cada función recibe un valor desconocido y devuelve
 * el valor ya validado (y copiado, si es un objeto) o lanza `ContextError`; nunca recorta.
 *
 * Los chequeos que dependen del estado del lote (regla 1, mutabilidad, transiciones, invariantes) están en apply.ts.
 * Las referencias se resuelven siempre contra el contexto previo al lote: un lote no puede usar ids que él mismo crea.
 * Los topes numéricos no son del contexto: llegan en `CheckEnv.limits`, pasados por quien creó el contexto.
 */

import { violation } from "./errors.ts";
import { cloneJson, isPlainObject, jsonProblem } from "./json.ts";
import {
  CALL_KINDS,
  CALL_STATUSES,
  CALL_VERDICTS,
  CONFIDENTIALITIES,
  ERROR_KINDS,
  INTEGRITIES,
  RECALLED_SOURCES,
  RESULT_ORIGINS,
  STEP_STATES,
  DROP_REASONS,
  ITEM_KINDS,
  ITEM_ORIGINS,
  ITEM_STATES,
  STOP_REASONS,
  TERMINAL_TASK_STATES,
  VERDICT_REASONS,
  VERIFIABLE_CALL_STATUSES,
} from "./types.ts";
import type {
  ArgTaint,
  CallInput,
  CallPatch,
  CallStatus,
  ChangeMeta,
  ContextLimits,
  ErrorInput,
  FactInput,
  FinishValue,
  JsonObject,
  OutputTaint,
  RecalledInput,
  RefInput,
  ResultEntry,
  StepInput,
  StepPatch,
  ItemOrigin,
  PlanItemInput,
  PlanItemPatch,
  TaintedValue,
} from "./types.ts";

/** Entorno de validación: topes y resolución de referencias contra el contexto previo al lote. */
export interface CheckEnv {
  readonly limits: ContextLimits;
  hasStep(id: string): boolean;
  hasRef(id: string): boolean;
  /** ¿Existe el ítem del plan, ya confirmado o agregado antes en el mismo lote? */
  hasItem(id: string): boolean;
}

// ───────────────────────── Primitivas ─────────────────────────

export function ensureObject(raw: unknown, what: string): Record<string, unknown> {
  if (!isPlainObject(raw)) violation("invalid_value", 3, `${what} debe ser un objeto JSON plano`);
  return raw;
}

/** Regla 3: los campos son exactamente los del esquema, todos presentes (lo que no aplica vale `null`). */
export function ensureKeys(obj: Record<string, unknown>, required: readonly string[], optional: readonly string[], what: string): void {
  for (const key of Object.keys(obj)) {
    if (!required.includes(key) && !optional.includes(key)) {
      violation("invalid_value", 3, `${what}: campo desconocido "${key}"`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(obj, key)) {
      violation("invalid_value", 3, `${what}: falta el campo "${key}" (todos los campos están siempre presentes; lo que no aplica vale null)`);
    }
  }
}

export function reqText(value: unknown, what: string): string {
  if (typeof value !== "string" || value.length === 0) violation("invalid_value", 3, `${what} debe ser un texto no vacío`);
  return value;
}

/** `null` o un texto no vacío: nunca `""`. Con `max`, el exceso es un error de tope (regla 7). */
function nullableText(value: unknown, what: string, max?: number): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0) violation("invalid_value", 3, `${what} debe ser null o un texto no vacío (nunca "")`);
  if (max !== undefined && value.length > max) violation("limit", 7, `${what} supera el tope de ${max} caracteres (tiene ${value.length})`);
  return value;
}

export function oneOf<T extends string>(value: unknown, list: readonly T[], what: string): T {
  if (typeof value !== "string" || !(list as readonly string[]).includes(value)) {
    violation("invalid_value", 3, `${what} debe ser uno de: ${list.join(", ")}`);
  }
  return value as T;
}

export function nullableOneOf<T extends string>(value: unknown, list: readonly T[], what: string): T | null {
  return value === null ? null : oneOf(value, list, what);
}

// ───────────────────────── Argumentos y hechos ─────────────────────────

/** Regla 3 (JSON plano) y regla 7 (ningún string supera `argsStringMax`; la anidación no supera `jsonMaxDepth`). */
function checkArgs(raw: unknown, limits: ContextLimits): JsonObject {
  if (!isPlainObject(raw)) violation("invalid_value", 3, "call.args debe ser null o un objeto JSON plano");
  const problem = jsonProblem(raw, { maxDepth: limits.jsonMaxDepth, maxString: limits.argsStringMax });
  if (problem?.kind === "limit") violation("limit", 7, `call.args${problem.path.slice(1)}: ${problem.detail}`);
  if (problem) violation("invalid_value", 3, `call.args${problem.path.slice(1)}: ${problem.detail}`);
  return cloneJson(raw as JsonObject);
}

const FACT_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Regla 7: formato de clave de `facts`. */
export function checkFactKey(key: string): string {
  if (!FACT_KEY_PATTERN.test(key)) violation("limit", 7, `la clave de hecho "${key}" no cumple ${FACT_KEY_PATTERN.source}`);
  return key;
}

// ───────────────────────── `add` ─────────────────────────

/** El paso trae solo la `instruction` (el ítem de la lista de pendientes que cumple). */
export function checkStepInput(raw: unknown, env: CheckEnv): StepInput {
  const o = ensureObject(raw, "step");
  ensureKeys(o, ["instruction"], ["itemId"], "step");
  const itemId = o.itemId === undefined || o.itemId === null ? null : reqText(o.itemId, "step.itemId");
  if (itemId !== null && !env.hasItem(itemId)) violation("invalid_value", 3, `step.itemId: el ítem "${itemId}" no existe`);
  return { instruction: reqText(o.instruction, "step.instruction"), itemId };
}

function checkOrigin(raw: unknown, env: CheckEnv): ItemOrigin {
  const o = ensureObject(raw, "plan.origin");
  ensureKeys(o, ["by", "of", "rule"], [], "plan.origin");
  const by = oneOf(o.by, ITEM_ORIGINS, "plan.origin.by");
  const of = by === "rewrite" ? reqText(o.of, "plan.origin.of") : null;
  if (by !== "rewrite" && o.of !== null) violation("invalid_value", 3, "plan.origin.of: solo en `rewrite`");
  if (of !== null && !env.hasItem(of)) violation("invalid_value", 3, `plan.origin.of: el ítem "${of}" no existe`);
  const rule = by === "template" ? reqText(o.rule, "plan.origin.rule") : null;
  if (by !== "template" && o.rule !== null) violation("invalid_value", 3, "plan.origin.rule: solo en `template`");
  return { by, of, rule };
}

function checkOrder(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) violation("invalid_value", 3, "plan.order: debe ser un número finito");
  return value;
}

export function checkPlanItemInput(raw: unknown, env: CheckEnv): Required<PlanItemInput> {
  const o = ensureObject(raw, "plan");
  ensureKeys(o, ["goal", "origin", "order"], ["kind"], "plan");
  return {
    goal: reqText(o.goal, "plan.goal"),
    origin: checkOrigin(o.origin, env),
    order: checkOrder(o.order),
    kind: o.kind === undefined ? null : nullableOneOf(o.kind, ITEM_KINDS, "plan.kind"),
  };
}

/** Campos mutables de un ítem del plan (regla 4): `state`, `kind`, `deps`, `order` y `dropReason`. `goal` y `origin` no cambian nunca. */
export function checkPlanItemPatch(raw: unknown, env: CheckEnv): PlanItemPatch {
  const o = ensureObject(raw, "update de ítem");
  const mutable = ["state", "kind", "deps", "order", "dropReason"];
  for (const key of Object.keys(o)) {
    if (!mutable.includes(key)) violation("not_mutable", 4, `el campo "${key}" de un ítem del plan no es mutable (solo ${mutable.join(", ")})`);
  }
  if (Object.keys(o).length === 0) violation("malformed_op", 2, "update de ítem: no trae ningún campo");
  const patch: PlanItemPatch = {};
  if (Object.hasOwn(o, "state")) patch.state = oneOf(o.state, ITEM_STATES, "plan.state");
  if (Object.hasOwn(o, "kind")) patch.kind = nullableOneOf(o.kind, ITEM_KINDS, "plan.kind");
  if (Object.hasOwn(o, "order")) patch.order = checkOrder(o.order);
  if (Object.hasOwn(o, "dropReason")) patch.dropReason = nullableOneOf(o.dropReason, DROP_REASONS, "plan.dropReason");
  if (Object.hasOwn(o, "deps")) {
    if (o.deps === null) patch.deps = null;
    else {
      if (!Array.isArray(o.deps)) violation("invalid_value", 3, "plan.deps: debe ser una lista de ids o null");
      patch.deps = o.deps.map((d, i) => {
        const id = reqText(d, `plan.deps[${i}]`);
        if (!env.hasItem(id)) violation("invalid_value", 3, `plan.deps: el ítem "${id}" no existe`);
        return id;
      });
    }
  }
  return patch;
}

export function checkCallInput(raw: unknown, env: CheckEnv): CallInput {
  const o = ensureObject(raw, "call");
  ensureKeys(o, ["stepId", "route", "tool", "kind", "args", "sig", "status", "summary", "ref"], ["taint", "argTaint", "undo"], "call");
  const stepId = reqText(o.stepId, "call.stepId");
  const route = reqText(o.route, "call.route");
  const tool = reqText(o.tool, "call.tool");
  const kind = oneOf(o.kind, CALL_KINDS, "call.kind");
  const status = oneOf(o.status, CALL_STATUSES, "call.status");
  const args = o.args === null ? null : checkArgs(o.args, env.limits);
  const sig = nullableText(o.sig, "call.sig");
  const summary = nullableText(o.summary, "call.summary", env.limits.summaryMax);
  const ref = nullableText(o.ref, "call.ref");

  // `args` es null solo cuando no hay objeto que guardar (`args_invalid` por JSON no parseable).
  if (args === null && status !== "args_invalid") violation("invalid_value", 3, "call.args vale null solo con `status = args_invalid`");
  // `sig` es null cuando no hubo argumentos resueltos (`args_invalid`); existe en el resto.
  if (args === null && sig !== null) violation("invalid_value", 3, "call.sig vale null cuando call.args vale null");
  if (sig === null && status !== "args_invalid") {
    violation("invalid_value", 3, `call.sig solo puede ser null con \`args_invalid\` (status = ${status})`);
  }

  if (!env.hasStep(stepId)) violation("dangling_ref", 5, `call.stepId "${stepId}" no existe`);
  if (ref !== null && !env.hasRef(ref)) violation("dangling_ref", 5, `call.ref "${ref}" no existe (primero se agrega la ref y después la llamada)`);
  const taint = o.taint === undefined || o.taint === null ? null : checkOutputTaint(o.taint);
  const argTaint = o.argTaint === undefined || o.argTaint === null ? null : checkArgTaint(o.argTaint);
  const undo = o.undo === undefined ? null : nullableText(o.undo, "call.undo");
  if (undo !== null && !/^j[0-9a-z]+$/.test(undo)) violation("invalid_value", 3, `call.undo: "${undo}" no es un id del diario`);
  return { stepId, route, tool, kind, args, sig, status, summary, ref, taint, argTaint, undo };
}

function checkOutputTaint(raw: unknown): OutputTaint {
  const o = ensureObject(raw, "call.taint");
  ensureKeys(o, ["integrity", "confidentiality", "from"], [], "call.taint");
  return { integrity: oneOf(o.integrity, INTEGRITIES, "call.taint.integrity"), confidentiality: oneOf(o.confidentiality, CONFIDENTIALITIES, "call.taint.confidentiality"), from: reqText(o.from, "call.taint.from") };
}

function checkTaintedValues(raw: unknown, what: string): TaintedValue[] {
  if (!Array.isArray(raw)) violation("invalid_value", 3, `${what}: debe ser una lista`);
  return (raw as unknown[]).map((item, i) => {
    const o = ensureObject(item, `${what}[${i}]`);
    ensureKeys(o, ["value", "origins"], [], `${what}[${i}]`);
    if (!Array.isArray(o.origins)) violation("invalid_value", 3, `${what}[${i}].origins: debe ser una lista`);
    return { value: reqText(o.value, `${what}[${i}].value`), origins: (o.origins as unknown[]).map((x, k) => reqText(x, `${what}[${i}].origins[${k}]`)) };
  });
}

function checkArgTaint(raw: unknown): ArgTaint {
  const o = ensureObject(raw, "call.argTaint");
  ensureKeys(o, ["external", "private"], [], "call.argTaint");
  return { external: checkTaintedValues(o.external, "call.argTaint.external"), private: checkTaintedValues(o.private, "call.argTaint.private") };
}

export function checkErrorInput(raw: unknown, env: CheckEnv): ErrorInput {
  const o = ensureObject(raw, "error");
  ensureKeys(o, ["stepId", "kind"], [], "error");
  const stepId = reqText(o.stepId, "error.stepId");
  const kind = oneOf(o.kind, ERROR_KINDS, "error.kind");
  if (!env.hasStep(stepId)) violation("dangling_ref", 5, `error.stepId "${stepId}" no existe`);
  return { stepId, kind };
}

export function checkRefInput(raw: unknown, env: CheckEnv): RefInput {
  const o = ensureObject(raw, "ref");
  ensureKeys(o, ["stepId", "label", "size", "where"], [], "ref");
  const stepId = reqText(o.stepId, "ref.stepId");
  const label = reqText(o.label, "ref.label");
  const size = o.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
    violation("invalid_value", 3, "ref.size debe ser un entero mayor o igual a 0 (caracteres)");
  }
  const where = reqText(o.where, "ref.where");
  if (!env.hasStep(stepId)) violation("dangling_ref", 5, `ref.stepId "${stepId}" no existe`);
  return { stepId, label, size, where };
}

const DEFAULT_RECALLED_KEY_MAX = 80;
const DEFAULT_RECALLED_VALUE_MAX = 300;
/** Mismo valor que `BUDGET.threadValueMax`: el contexto no importa `budget`, así que quien no pasa el tope usa este. */
const DEFAULT_THREAD_VALUE_MAX = 8000;

export function checkRecalledInput(raw: unknown, env: CheckEnv): RecalledInput {
  const o = ensureObject(raw, "recalled");
  ensureKeys(o, ["stepId", "source", "key", "value", "from"], [], "recalled");
  const stepId = nullableText(o.stepId, "recalled.stepId");
  if (stepId !== null && !env.hasStep(stepId)) violation("dangling_ref", 5, `recalled.stepId "${stepId}" no existe`);
  const source = oneOf(o.source, RECALLED_SOURCES, "recalled.source");
  const keyMax = env.limits.recalledKeyMax ?? DEFAULT_RECALLED_KEY_MAX;
  const key = reqText(o.key, "recalled.key");
  if (key.length > keyMax) violation("limit", 7, `recalled.key supera el tope de ${keyMax} caracteres (tiene ${key.length})`);
  const valueMax = source === "thread" || source === "session" ? (env.limits.threadValueMax ?? DEFAULT_THREAD_VALUE_MAX) : (env.limits.recalledValueMax ?? DEFAULT_RECALLED_VALUE_MAX);
  const value = reqText(o.value, "recalled.value");
  if (value.length > valueMax) violation("limit", 7, `recalled.value supera el tope de ${valueMax} caracteres (tiene ${value.length})`);
  const from = nullableText(o.from, "recalled.from");
  return { stepId, source, key, value, from };
}

// ───────────────────────── `update` ─────────────────────────

/** Campo mutable de `steps`: solo `state` (regla 4; el resto se rechaza como no mutable). */
export function checkStepPatch(raw: unknown): StepPatch {
  const o = ensureObject(raw, "update de paso");
  for (const key of Object.keys(o)) {
    if (key !== "state") violation("not_mutable", 4, `el campo "${key}" de un paso no es mutable (solo \`state\`)`);
  }
  ensureKeys(o, ["state"], [], "update de paso");
  return { state: oneOf(o.state, STEP_STATES, "step.state") };
}

/** Campos mutables de `calls`: `verdict` y `reason`, siempre juntos (regla 4). La regla de "una sola vez" está en apply.ts. */
export function checkCallPatch(raw: unknown): CallPatch {
  const o = ensureObject(raw, "update de llamada");
  for (const key of Object.keys(o)) {
    if (key !== "verdict" && key !== "reason") {
      violation("not_mutable", 4, `el campo "${key}" de una llamada no es mutable (solo \`verdict\` y \`reason\`, juntos)`);
    }
  }
  ensureKeys(o, ["verdict", "reason"], [], "update de llamada");
  const verdict = oneOf(o.verdict, CALL_VERDICTS, "call.verdict");
  const reason = nullableOneOf(o.reason, VERDICT_REASONS, "call.reason");
  if (verdict === "rejected" && reason === null) violation("invalid_value", 3, "un veredicto `rejected` requiere `reason`");
  if (verdict === "approved" && reason !== null) violation("invalid_value", 3, "`reason` solo existe con `rejected`");
  return { verdict, reason };
}

/** Se verifica toda llamada ejecutada salvo `interrupted`, `waiting_input` y `denied`. */
export function assertVerifiable(callId: string, status: CallStatus): void {
  if (!(VERIFIABLE_CALL_STATUSES as readonly string[]).includes(status)) {
    violation("transition", 6, `la llamada ${callId} (status = ${status}) no se verifica: su \`verdict\` queda null`);
  }
}

// ───────────────────────── `set` y `finish` ─────────────────────────

/** Regla 3, 5 y 7: valor del hecho (tope `factValueMax`), paso de origen existente. */
export function checkFactInput(raw: unknown, env: CheckEnv): FactInput {
  const o = ensureObject(raw, "hecho");
  ensureKeys(o, ["value", "stepId"], [], "hecho");
  const value = nullableText(o.value, "fact.value", env.limits.factValueMax);
  const stepId = reqText(o.stepId, "fact.stepId");
  if (!env.hasStep(stepId)) violation("dangling_ref", 5, `fact.stepId "${stepId}" no existe`);
  return { value, stepId };
}

export function checkResultInput(raw: unknown): ResultEntry {
  const o = ensureObject(raw, "result");
  ensureKeys(o, ["text", "origin"], [], "result");
  return { text: reqText(o.text, "result.text"), origin: oneOf(o.origin, RESULT_ORIGINS, "result.origin") };
}

export function checkFinishValue(raw: unknown): FinishValue {
  const o = ensureObject(raw, "finish");
  ensureKeys(o, ["state", "stopReason"], [], "finish");
  return {
    state: oneOf(o.state, TERMINAL_TASK_STATES, "finish.state"),
    stopReason: nullableOneOf(o.stopReason, STOP_REASONS, "finish.stopReason"),
  };
}

/** `meta` es opcional, opaco y categórico: se exige solo que sea un objeto plano de valores primitivos. */
export function checkMeta(raw: unknown): ChangeMeta | null {
  if (raw === undefined || raw === null) return null;
  const o = ensureObject(raw, "meta");
  const copy: Record<string, string | number | boolean | null> = {};
  for (const key of Object.keys(o)) {
    const v = o[key];
    const primitive = v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
    if (!primitive) violation("invalid_value", 3, `meta.${key} debe ser un valor primitivo (meta es categórico, sin estructura ni prosa)`);
    copy[key] = v as string | number | boolean | null;
  }
  return copy;
}