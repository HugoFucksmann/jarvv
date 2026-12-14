/**
 * `ctx.apply`: única puerta de escritura.
 *
 * `prepareBatch` valida y arma el lote completo SIN tocar el contexto (se trabaja sobre un borrador: elementos nuevos
 * y copias al escribir de los modificados) y devuelve `commit()`. Si cualquier operación o comprobación final falla
 * lanza `ContextError`, el contexto queda intacto y no hay evento: atomicidad.
 *
 * Orden de las reglas por operación: 1 tarea abierta → 2 operación y destino → 3 valor → 4 mutabilidad →
 * 5 referencias → 7 topes. La regla 6 (transiciones e invariantes del estado) se comprueba una sola vez, al final del lote.
 * Las referencias se resuelven contra el contexto previo al lote: un lote no puede usar ids que él mismo crea.
 */

import { assertFinalState } from "./closure.ts";
import { ContextError, violation } from "./errors.ts";
import { existsIn, makeId, parseId } from "./ids.ts";
import { deepFreeze, isPlainObject } from "./json.ts";
import {
  assertVerifiable,
  checkCallInput,
  checkCallPatch,
  checkErrorInput,
  checkFactInput,
  checkFactKey,
  checkFinishValue,
  checkPlanItemInput,
  checkPlanItemPatch,
  checkRecalledInput,
  checkRefInput,
  checkResultInput,
  checkStepInput,
  checkStepPatch,
} from "./validate.ts";
import type { CheckEnv } from "./validate.ts";
import type {
  Call,
  ContextData,
  ContextLimits,
  ErrorEntry,
  Fact,
  FinishValue,
  ItemState,
  NormalizedOp,
  PlanItem,
  RecalledEntry,
  Ref,
  ResultEntry,
  SectionName,
  Step,
  StepState,
} from "./types.ts";

/** Transiciones de `step.state`. `completed` y `failed` son finales. */
const ALLOWED_STEP_TRANSITIONS: { readonly [S in StepState]: readonly StepState[] } = {
  running: ["completed", "failed"],
  completed: [],
  failed: [],
};

/** Transiciones de `plan[].state`. `done`, `replaced` y `dropped` son finales: el ítem ya no cambia. */
const ALLOWED_ITEM_TRANSITIONS: { readonly [S in ItemState]: readonly ItemState[] } = {
  pending: ["running", "dropped"],
  running: ["done", "failed"],
  failed: ["replaced", "dropped"],
  done: [],
  replaced: [],
  dropped: [],
};
const FINAL_ITEM_STATES: readonly ItemState[] = ["done", "replaced", "dropped"];

const OP_KEYS = ["op", "target", "value"];

interface PreparedBatch {
  /** Operaciones normalizadas (con `id` y `at` asignados), congeladas. */
  readonly ops: NormalizedOp[];
  /** Ids creados por el lote, en el orden de las operaciones `add`. */
  readonly ids: string[];
  /** Aplica el lote al contexto. No puede fallar: todo se validó antes. */
  commit(): void;
}

interface Added {
  steps: Step[];
  calls: Call[];
  errors: ErrorEntry[];
  refs: Ref[];
  recalled: RecalledEntry[];
  plan: PlanItem[];
}

function has(obj: object, key: string): boolean {
  return Object.hasOwn(obj, key);
}

class Draft {
  private readonly data: ContextData;
  private readonly at: number;
  private readonly added: Added = { steps: [], calls: [], errors: [], refs: [], recalled: [], plan: [] };
  private readonly patchedSteps = new Map<number, Step>();
  private readonly patchedItems = new Map<number, PlanItem>();
  private readonly patchedCalls = new Map<number, Call>();
  private readonly facts = new Map<string, Fact>();
  private result: ResultEntry | null | undefined = undefined;
  private finish: FinishValue | null = null;
  private touchedSteps = false;
  readonly ops: NormalizedOp[] = [];
  readonly ids: string[] = [];

  constructor(data: ContextData, at: number) {
    this.data = data;
    this.at = at;
  }

  // ─────────── Estado del borrador ───────────

  /** Regla 1: la tarea es terminal (ya antes del lote, o por un `finish` anterior dentro de él). */
  private isClosed(): boolean {
    return this.data.task.state !== "running" || this.finish !== null;
  }

  private currentResult(): ResultEntry | null {
    return this.result !== undefined ? this.result : this.data.result;
  }

  private stepAt(index: number): Step {
    return this.patchedSteps.get(index) ?? this.data.steps[index];
  }

  private callAt(index: number): Call {
    return this.patchedCalls.get(index) ?? this.data.calls[index];
  }

  private nextId(section: SectionName): string {
    const id = makeId(section, this.data[section].length + this.added[section].length);
    this.ids.push(id);
    return id;
  }

  private record(op: NormalizedOp): void {
    this.ops.push(Object.freeze(op));
  }

  /** Vista final de los pasos (contexto previo + modificaciones + nuevos) para las comprobaciones de fin de lote. */
  private itemAt(index: number): PlanItem {
    return this.patchedItems.get(index) ?? this.data.plan[index];
  }

  /** ¿Existe el ítem, confirmado o agregado antes en este lote? */
  private finalPlan(): PlanItem[] {
    return this.data.plan.map((item, i) => this.patchedItems.get(i) ?? item).concat(this.added.plan);
  }

  private finalSteps(): Step[] {
    return this.data.steps.map((s, i) => this.patchedSteps.get(i) ?? s).concat(this.added.steps);
  }

  private finalCalls(): Call[] {
    return this.data.calls.map((c, i) => this.patchedCalls.get(i) ?? c).concat(this.added.calls);
  }

  // ─────────── Procesamiento de una operación ───────────

  process(raw: unknown, env: CheckEnv): void {
    // Regla 2: operación bien formada.
    if (!isPlainObject(raw)) violation("malformed_op", 2, "la operación debe ser un objeto { op, target, value }");
    for (const key of Object.keys(raw)) {
      if (!OP_KEYS.includes(key)) violation("malformed_op", 2, `la operación tiene un campo desconocido "${key}"`);
    }
    const { op, target } = raw;
    if (op !== "add" && op !== "update" && op !== "set" && op !== "finish") {
      violation("malformed_op", 2, "`op` debe ser add, update, set o finish");
    }
    if (typeof target !== "string" || target.length === 0) violation("malformed_op", 2, "`target` debe ser un texto no vacío");
    if (!has(raw, "value")) violation("malformed_op", 2, "la operación no trae `value`");

    // Regla 1: tarea abierta; si es terminal, solo se admite escribir `result`.
    if (this.isClosed() && !(op === "set" && target === "result")) {
      violation("closed", 1, "la tarea está cerrada: solo se admite escribir `result` una vez");
    }

    switch (op) {
      case "add":
        this.add(target, raw.value, env);
        return;
      case "update":
        this.update(target, raw.value, env);
        return;
      case "set":
        this.set(target, raw.value, env);
        return;
      case "finish":
        this.finishTask(target, raw.value);
        return;
    }
  }

  private add(target: string, value: unknown, env: CheckEnv): void {
    switch (target) {
      case "steps": {
        const v = checkStepInput(value, env);
        // El paso nace `running`.
        const element: Step = deepFreeze({ id: this.nextId("steps"), at: this.at, instruction: v.instruction, itemId: v.itemId ?? null, state: "running" as const });
        this.added.steps.push(element);
        this.touchedSteps = true;
        this.record({ op: "add", target: "steps", value: element });
        return;
      }
      case "calls": {
        const v = checkCallInput(value, env);
        const element: Call = deepFreeze({
          id: this.nextId("calls"),
          stepId: v.stepId,
          at: this.at,
          route: v.route,
          tool: v.tool,
          kind: v.kind,
          args: v.args,
          sig: v.sig,
          status: v.status,
          verdict: null,
          reason: null,
          summary: v.summary,
          ref: v.ref,
          taint: v.taint ?? null,
          argTaint: v.argTaint ?? null,
          undo: v.undo ?? null,
        });
        this.added.calls.push(element);
        this.record({ op: "add", target: "calls", value: element });
        return;
      }
      case "errors": {
        const v = checkErrorInput(value, env);
        const element: ErrorEntry = deepFreeze({ id: this.nextId("errors"), stepId: v.stepId, at: this.at, kind: v.kind });
        this.added.errors.push(element);
        this.record({ op: "add", target: "errors", value: element });
        return;
      }
      case "refs": {
        const v = checkRefInput(value, env);
        const element: Ref = deepFreeze({
          id: this.nextId("refs"),
          stepId: v.stepId,
          at: this.at,
          label: v.label,
          size: v.size,
          where: v.where,
        });
        this.added.refs.push(element);
        this.record({ op: "add", target: "refs", value: element });
        return;
      }
      case "recalled": {
        const v = checkRecalledInput(value, env);
        const duplicate =
          this.data.recalled.some((r) => r.source === v.source && r.key === v.key) ||
          this.added.recalled.some((r) => r.source === v.source && r.key === v.key);
        if (duplicate) {
          violation("invariant", 6, `invariante: ya existe un aporte de memoria con fuente "${v.source}" y clave "${v.key}"`);
        }
        const element: RecalledEntry = deepFreeze({
          id: this.nextId("recalled"),
          at: this.at,
          stepId: v.stepId,
          source: v.source,
          key: v.key,
          value: v.value,
          from: v.from,
        });
        this.added.recalled.push(element);
        this.record({ op: "add", target: "recalled", value: element });
        return;
      }
      case "plan": {
        const v = checkPlanItemInput(value, env);
        // El ítem nace `pending`, sin dependencias calculadas.
        const element: PlanItem = deepFreeze({
          id: this.nextId("plan"),
          at: this.at,
          goal: v.goal,
          origin: v.origin,
          kind: v.kind,
          deps: null,
          state: "pending" as const,
          order: v.order,
          dropReason: null,
        });
        this.added.plan.push(element);
        this.record({ op: "add", target: "plan", value: element });
        return;
      }
      default:
        violation("unknown_target", 2, `\`add\` no aplica a "${target}" (solo steps, calls, errors, refs, recalled y plan)`);
    }
  }

  private update(target: string, value: unknown, env: CheckEnv): void {
    const parsed = parseId(target);
    if (parsed === null) violation("malformed_op", 2, `el destino de \`update\` es el id de un elemento (se recibió "${target}")`);
    if (!existsIn(this.data, parsed.section, target)) {
      violation("unknown_target", 2, `el elemento "${target}" no existe (un lote no puede actualizar lo que él mismo crea)`);
    }
    switch (parsed.section) {
      case "steps": {
        const patch = checkStepPatch(value);
        const next: Step = deepFreeze({ ...this.stepAt(parsed.index), ...patch });
        this.patchedSteps.set(parsed.index, next);
        this.touchedSteps = true;
        this.record({ op: "update", target, value: deepFreeze({ ...patch }) });
        return;
      }
      case "calls": {
        const patch = checkCallPatch(value);
        const current = this.callAt(parsed.index);
        assertVerifiable(current.id, current.status);
        // Regla 4 (tabla de campos mutables): `verdict` y `reason` se escriben una sola vez, mientras `verdict` sea null.
        if (current.verdict !== null) {
          violation("not_mutable", 4, `la llamada ${current.id} ya tiene veredicto: se escribe una sola vez (un reintento es una llamada nueva)`);
        }
        const next: Call = deepFreeze({ ...current, verdict: patch.verdict, reason: patch.reason });
        this.patchedCalls.set(parsed.index, next);
        this.record({ op: "update", target, value: deepFreeze({ ...patch }) });
        return;
      }
      case "plan": {
        const patch = checkPlanItemPatch(value, env);
        const current = this.itemAt(parsed.index);
        if (FINAL_ITEM_STATES.includes(current.state)) {
          violation("not_mutable", 4, `el ítem ${current.id} está \`${current.state}\`: ya no cambia`);
        }
        if (patch.state !== undefined && patch.state !== current.state && !ALLOWED_ITEM_TRANSITIONS[current.state].includes(patch.state)) {
          violation("transition", 6, `ítem ${current.id}: la transición ${current.state} → ${patch.state} no está permitida`);
        }
        const next: PlanItem = deepFreeze({ ...current, ...patch, deps: patch.deps === undefined ? current.deps : patch.deps === null ? null : [...patch.deps] });
        this.patchedItems.set(parsed.index, next);
        this.record({ op: "update", target, value: deepFreeze({ ...patch }) });
        return;
      }
      default:
        // Regla 4: errors y refs son inmutables.
        violation("not_mutable", 4, `los elementos de \`${parsed.section}\` son inmutables: "${target}" no se puede actualizar`);
    }
  }

  private set(target: string, value: unknown, env: CheckEnv): void {
    if (target === "result") {
      // Regla 1: `result` solo se escribe con la tarea ya en estado terminal, en un `apply` posterior al `finish`.
      if (this.data.task.state === "running") {
        violation("not_mutable", 1, "`result` solo se escribe con la tarea en estado terminal, en un `apply` posterior al `finish`");
      }
      const v = checkResultInput(value);
      // Regla 4: `result` se escribe una sola vez (mientras sea null).
      if (this.currentResult() !== null) violation("not_mutable", 4, "`result` ya tiene valor: se escribe una sola vez");
      const entry: ResultEntry = deepFreeze({ text: v.text, origin: v.origin });
      this.result = entry;
      this.record({ op: "set", target: "result", value: entry });
      return;
    }
    if (target.startsWith("facts.")) {
      const key = checkFactKey(target.slice("facts.".length));
      const v = checkFactInput(value, env);
      // `stepId` y `at` se actualizan en cada `set` (regla 4, tabla de campos mutables).
      const fact: Fact = deepFreeze({ value: v.value, stepId: v.stepId, at: this.at });
      this.facts.set(key, fact);
      this.record({ op: "set", target: `facts.${key}`, value: fact });
      return;
    }
    violation("unknown_target", 2, `\`set\` no aplica a "${target}" (solo \`facts.<clave>\` y \`result\`)`);
  }

  private finishTask(target: string, value: unknown): void {
    if (target !== "task") violation("unknown_target", 2, `\`finish\` aplica a "task", no a "${target}"`);
    const v = checkFinishValue(value);
    // El estado y el motivo se validan contra la tabla de transiciones al final del lote, con la vista final de calls y steps.
    this.finish = deepFreeze({ state: v.state, stopReason: v.stopReason });
    this.record({ op: "finish", target: "task", value: this.finish });
  }

  // ─────────── Regla 6: comprobaciones al final del lote ───────────

  checkEnd(): void {
    if (this.touchedSteps) {
      for (const [index, next] of this.patchedSteps) {
        const prev = this.data.steps[index];
        // Transiciones de `step.state`.
        if (next.state !== prev.state && !ALLOWED_STEP_TRANSITIONS[prev.state].includes(next.state)) {
          violation("transition", 6, `paso ${prev.id}: la transición ${prev.state} → ${next.state} no está permitida`);
        }
      }
      // Invariante 2: como máximo un paso `running`.
      const running = this.finalSteps().filter((s) => s.state === "running").length;
      if (running > 1) violation("invariant", 6, `hay ${running} pasos \`running\` (máximo uno)`);
    }
    if (this.patchedItems.size > 0 || this.added.plan.length > 0) {
      const plan = this.finalPlan();
      // Como máximo un ítem `running`, y `dropReason` presente solo (y siempre) en un ítem `dropped`.
      const running = plan.filter((item) => item.state === "running").length;
      if (running > 1) violation("invariant", 6, `hay ${running} ítems \`running\` en el plan (máximo uno)`);
      for (const item of plan) {
        if ((item.state === "dropped") !== (item.dropReason !== null)) {
          violation("invariant", 6, `ítem ${item.id}: \`dropReason\` va solo y siempre con \`dropped\``);
        }
      }
    }
    // Invariante 3 y tabla de estado terminal por motivo de detención.
    if (this.finish !== null) {
      assertFinalState(this.finish.state, this.finish.stopReason, this.finalCalls());
    }
  }

  // ─────────── Confirmación ───────────

  commit(): void {
    const data = this.data;
    for (const [index, step] of this.patchedSteps) data.steps[index] = step;
    for (const [index, call] of this.patchedCalls) data.calls[index] = call;
    for (const [index, item] of this.patchedItems) data.plan[index] = item;
    for (const element of this.added.plan) data.plan.push(element);
    for (const element of this.added.steps) data.steps.push(element);
    for (const element of this.added.calls) data.calls.push(element);
    for (const element of this.added.errors) data.errors.push(element);
    for (const element of this.added.refs) data.refs.push(element);
    for (const element of this.added.recalled) data.recalled.push(element);
    for (const [key, fact] of this.facts) data.facts[key] = fact;
    if (this.result !== undefined) data.result = this.result;
    if (this.finish !== null) {
      data.task = deepFreeze({ ...data.task, state: this.finish.state, stopReason: this.finish.stopReason });
    }
  }
}

/**
 * Valida y arma un lote sin modificar `data`. `raw` es una operación o un arreglo de operaciones; `at` es la marca
 * de tiempo única del lote; `limits` son los topes que pasó quien creó el contexto.
 */
export function prepareBatch(data: ContextData, raw: unknown, at: number, limits: ContextLimits): PreparedBatch {
  const rawOps: readonly unknown[] = Array.isArray(raw) ? raw : [raw];
  if (rawOps.length === 0) violation("malformed_op", 2, "el lote no tiene operaciones");

  const draft = new Draft(data, at);
  const env: CheckEnv = {
    limits,
    hasStep: (id) => existsIn(data, "steps", id),
    hasRef: (id) => existsIn(data, "refs", id),
    hasItem: (id) => existsIn(data, "plan", id),
  };

  rawOps.forEach((rawOp, index) => {
    try {
      draft.process(rawOp, env);
    } catch (error) {
      throw error instanceof ContextError && error.opIndex === null ? error.withOp(index) : error;
    }
  });
  draft.checkEnd();

  return { ops: draft.ops, ids: draft.ids, commit: () => draft.commit() };
}
