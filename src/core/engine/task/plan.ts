/**
 * JARVIS Core — El plan de la tarea (doc de rediseño 01): los ítems viven en la sección `plan` del contexto y cambian solo por `apply`.
 *
 * Reemplaza a `TaskList`, que vivía en una variable local de `runTask`. El modelo genera la primera lista igual que antes (`{"pending":[...]}`); tras un paso fallido ya no
 * reescribe la lista entera: devuelve con qué reemplazar el ítem fallido (`{"replace":[...]}`, `applyReplace`) y el código conserva el resto. Por eso desaparecen
 * `reconcileList` en la reescritura, `skips_failed_item`, `no_replacement`, `empty_list_rejected` y el diferido: un ítem que no se puede hacer se abandona (`gave_up`), caen
 * los que dependen de él (`blocked_by_failed`) y siguen los independientes.
 *
 * Lo que sigue igual que en `TaskList`: el reintento idéntico (una vez por ítem tras `tool_failed`, o tras `review_rejected` en el primer fallo, o cuando el usuario respondió),
 * las reaperturas al cierre (`MAX_REOPENS`) y `reconcileList` contra lo hecho al confirmar con la lista vacía. Esos conteos son del motor mientras corre la tarea y no
 * entran al contexto.
 */

import { toolComposesFromReads } from "../../tools/manifest.ts";
import type { ItemOrigin, ItemOriginKind, Op, PlanItem, TaskContext } from "../../ctx/index.ts";
import type { StepFailureCause } from "../shared/outcomes.ts";
import { exactlyDistinct, itemKey, reconcileList, sameNormalizedText } from "./pendingList.ts";

/** Reaperturas del plan por tarea al cierre (Decisión 5 o el libro de requisitos). */
export const MAX_REOPENS = 2;
/** La regla de origen de una verificación que se repite tras completar un entregable (`PlanEvidence.rechecks`). */
const RECHECK_RULE = "recheck";

/** Ítems abiertos: los que todavía cuentan para terminar la tarea. */
const OPEN_STATES: readonly PlanItem["state"][] = ["pending", "running", "failed"];

/** Resultado de aplicar una reescritura. `gave_up`: el modelo dijo que el ítem no se puede hacer (lista vacía); lo abandona quien llama, tras calcular las dependencias. */
export type ReplaceTransition = "accepted" | "identical_retry" | "identical_rewrite" | "gave_up";

const origin = (by: ItemOriginKind, extra: Partial<Pick<ItemOrigin, "of" | "rule">> = {}): ItemOrigin => ({ by, of: extra.of ?? null, rule: extra.rule ?? null });

/** Por qué falló el paso, en una línea fija por causa (lo ve el prompt de reescritura). */
export const FAILURE_WHY: Readonly<Record<StepFailureCause, string>> = {
  call_cap: "Too many attempts without a result.",
  repeat_blocked: "The same attempt was repeated and blocked.",
  review_rejected: "The safety review rejected the arguments.",
  verify_rejected: "The result did not accomplish the goal.",
  tool_failed: "The tool returned an error.",
  user_rejected: "The user rejected the operation.",
  denied: "Access was denied: the location is protected or not allowed.",
  no_tools: "No available tool can do this.",
};

export class Plan {
  /** ¿Toca consultar al modelo de pendientes (primera lista o confirmación con el plan vacío)? */
  private asking = true;
  private reopens = 0;
  /** Ítems (por texto normalizado) que ya usaron su único reintento idéntico. */
  private readonly identicalRetried = new Set<string>();
  /** Pasos fallidos seguidos del ítem de adelante y de sus reescrituras; se reinicia al cumplirse un ítem. */
  private failStreak = 0;
  private failedCause: StepFailureCause | null = null;
  /** ¿El usuario respondió (pregunta de atasco o de rechazo) tras el fallo? */
  private userAnswered = false;

  constructor(private readonly ctx: TaskContext) {}

  /** Todos los ítems, en el orden del plan. */
  get items(): readonly PlanItem[] {
    return [...this.ctx.find("plan", {})].sort((a, b) => a.order - b.order);
  }

  private get open(): readonly PlanItem[] {
    return this.items.filter((item) => OPEN_STATES.includes(item.state));
  }

  /** Los objetivos que faltan, en orden (la lista que ve el modelo y el usuario). */
  get pending(): readonly string[] {
    return this.open.map((item) => item.goal);
  }

  get isEmpty(): boolean {
    return this.open.length === 0;
  }

  /** El ítem de adelante: el próximo paso. */
  get head(): PlanItem | undefined {
    return this.open[0];
  }

  /** El ítem cuyo último paso falló y espera reescritura. */
  get failedItem(): PlanItem | undefined {
    return this.items.find((item) => item.state === "failed");
  }

  /** Los ítems abiertos detrás del fallido. */
  get laterItems(): readonly PlanItem[] {
    return this.open.filter((item) => item.state === "pending");
  }

  /** Por qué falló el ítem que espera reescritura. */
  get failureCause(): StepFailureCause | null {
    return this.failedCause;
  }

  get needsModel(): boolean {
    return this.asking;
  }

  get canReopen(): boolean {
    return this.reopens < MAX_REOPENS;
  }

  /** Ítems abandonados por algo que no fue decisión del usuario: la tarea no puede cerrar `completed`. */
  get droppedByFailure(): readonly PlanItem[] {
    return this.items.filter((item) => item.state === "dropped" && item.dropReason !== "user_removed" && item.dropReason !== "to_answer");
  }

  private nextOrder(): number {
    const items = this.items;
    return items.length === 0 ? 0 : items[items.length - 1].order + 1;
  }

  /** Agrega ítems al final del plan. Devuelve sus ids. */
  private append(goals: readonly string[], from: ItemOrigin): string[] {
    if (goals.length === 0) return [];
    const base = this.nextOrder();
    return this.ctx.apply(goals.map((goal, i) => ({ op: "add" as const, target: "plan" as const, value: { goal, origin: from, order: base + i } }))).ids;
  }

  /** Empieza con ítems que no necesitan al modelo: la solicitud literal (una acción) o la lista que aprobó el usuario. */
  seed(goals: readonly string[], by: "literal" | "user" | "initial"): string[] {
    this.asking = false;
    return this.append(goals, origin(by));
  }

  /** El modelo de pendientes ya contestó y el próximo paso puede ejecutarse. */
  modelAnswered(): void {
    this.asking = false;
  }

  /**
   * Lista del modelo de pendientes con el plan vacío: la primera de la tarea o la confirmación al vaciarse. La primera solo quita lo literalmente repetido; la
   * confirmación quita lo ya cumplido (`reconcileList`) y, si Decisión 5 dijo con seguridad que falta algo (`incompleteBefore`) pero la lista quedó vacía solo por
   * parecerse a lo hecho, reabre hasta `MAX_REOPENS` veces. Devuelve los ids agregados.
   */
  acceptModelList(modelList: readonly string[], incompleteBefore: boolean): string[] {
    const done = this.items.filter((item) => item.state === "done").map((item) => item.goal);
    const first = this.items.length === 0;
    if (first) return this.append(exactlyDistinct(modelList), origin("initial"));
    let fresh = reconcileList(modelList, [], done);
    if (fresh.length === 0 && modelList.length > 0 && incompleteBefore && this.reopens < MAX_REOPENS) {
      fresh = modelList.filter((item) => !done.some((d) => sameNormalizedText(d, item)));
      if (fresh.length > 0) this.reopens++;
    }
    return this.append(fresh, origin("missing"));
  }

  /** Reabre el plan con ítems que dio el código (huecos del libro de requisitos). `[]` si no hay o no quedan reaperturas. */
  reopenWith(goals: readonly string[], rule: string, rechecks: readonly string[] = []): string[] {
    if (goals.length === 0 || this.reopens >= MAX_REOPENS) return [];
    this.reopens++;
    this.asking = false;
    const added = this.append(goals, origin("template", { rule }));
    // Las verificaciones que corrieron antes de completarse lo verificado se repiten al final (`PlanEvidence.rechecks`).
    return [...added, ...this.append(rechecks, origin("template", { rule: RECHECK_RULE }))];
  }

  /**
   * El usuario revisó la lista (modo deliberativo): los ítems abiertos que no quedaron en su lista pasan a `dropped: user_removed`, los nuevos entran con `origin: user` y
   * el orden queda el de su lista.
   */
  applyUserReview(list: readonly string[]): string[] {
    this.asking = false;
    const unused = [...this.open];
    const base = this.nextOrder();
    const placed: Op[] = list.map((goal, i) => {
      const at = unused.findIndex((item) => sameNormalizedText(item.goal, goal));
      if (at === -1) return { op: "add", target: "plan", value: { goal, origin: origin("user"), order: base + i } };
      const [match] = unused.splice(at, 1);
      return { op: "update", target: match.id, value: { order: base + i } };
    });
    const ops: Op[] = [...unused.map((item): Op => ({ op: "update", target: item.id, value: { state: "dropped", dropReason: "user_removed" } })), ...placed];
    return ops.length === 0 ? [] : this.ctx.apply(ops).ids;
  }

  /**
   * Buzón: lo pendiente pasa a ser `remaining` (replanteo por una nota del usuario, doc 05 §4). Un ítem pendiente que sigue igual se conserva (mismo id y tipo); los demás
   * caen `replanned` y los nuevos entran con origen `note`. Lo hecho no se toca. Devuelve los ids nuevos.
   */
  applyNote(remaining: readonly string[]): string[] {
    this.asking = false;
    const unused = this.items.filter((item) => item.state === "pending");
    const base = this.nextOrder();
    const placed: Op[] = remaining.map((goal, i) => {
      const at = unused.findIndex((item) => sameNormalizedText(item.goal, goal));
      if (at === -1) return { op: "add", target: "plan", value: { goal, origin: origin("note"), order: base + i } };
      const [match] = unused.splice(at, 1);
      return { op: "update", target: match.id, value: { order: base + i } };
    });
    const ops: Op[] = [...unused.map((item): Op => ({ op: "update", target: item.id, value: { state: "dropped", dropReason: "replanned" } })), ...placed];
    if (ops.length === 0) return [];
    const ids = this.ctx.apply(ops).ids;
    const kept = new Set(this.items.map((item) => item.id));
    return ids.filter((id) => kept.has(id) && this.items.find((item) => item.id === id)?.origin.by === "note");
  }

  /** El ítem de adelante empieza su paso. */
  start(item: PlanItem): void {
    this.ctx.apply({ op: "update", target: item.id, value: { state: "running" } });
  }

  /**
   * El paso del ítem en curso terminó bien. Un ítem que no es `gather` y se cumplió con una escritura que compone su texto con lo leído (`composesFromReads`:
   * `write_file`, `edit_file`) pasa a `produce` (doc de rediseño 01 §9.2): el cierre comprueba que el artefacto contenga los hallazgos.
   */
  complete(item: PlanItem): void {
    this.failStreak = 0;
    const produced = item.kind !== "gather" && this.producedBy(item);
    this.ctx.apply({ op: "update", target: item.id, value: produced ? { state: "done", kind: "produce" } : { state: "done" } });
  }

  /** ¿El último paso del ítem se aprobó con una escritura que compone lo leído? */
  private producedBy(item: PlanItem): boolean {
    const step = this.ctx.find("steps", {}).filter((s) => s.itemId === item.id).at(-1);
    if (step === undefined) return false;
    return this.ctx.find("calls", { stepId: step.id }).some((c) => c.kind === "write" && c.verdict === "approved" && toolComposesFromReads(c.tool));
  }

  /**
   * Lo que el modelo de pendientes o de reescritura separó como mensaje al usuario (`tell`): queda en el plan como ítem que no se ejecuta (`dropped`, `to_answer`) y su
   * texto llega a la respuesta final. Va después de la lista (no cuenta como primera lista) y sin repetir un mensaje ya anotado. `of`: el ítem fallido que lo trajo.
   */
  tell(texts: readonly string[], of: string | null = null): void {
    const told = this.items.filter((i) => i.dropReason === "to_answer").map((i) => i.goal);
    const fresh = exactlyDistinct(texts).filter((t) => !told.some((g) => sameNormalizedText(g, t)));
    if (fresh.length === 0) return;
    const ids = this.append(fresh, of === null ? origin("missing") : origin("rewrite", { of }));
    this.ctx.apply(ids.map((id) => ({ op: "update" as const, target: id, value: { state: "dropped" as const, dropReason: "to_answer" as const } })));
  }

  /** El paso del ítem en curso falló (`cause`): espera reescritura. */
  fail(item: PlanItem, cause: StepFailureCause, userAnswered: boolean): void {
    this.failStreak++;
    this.failedCause = cause;
    this.userAnswered = userAnswered;
    this.ctx.apply({ op: "update", target: item.id, value: { state: "failed" } });
  }

  /**
   * La reescritura del modelo para el ítem fallido. Vacía → `gave_up` (sin cambios: quien llama abandona el ítem con sus dependientes). Si el primer ítem repite el texto
   * normalizado del fallido → `identical_retry` si queda el reintento (el ítem se reemplaza por uno igual) o `identical_rewrite` (sin cambios). Si no, los ítems nuevos
   * ocupan el lugar del fallido y los de atrás no se tocan.
   */
  applyReplace(goals: readonly string[]): ReplaceTransition {
    const failed = this.failedItem;
    if (failed === undefined) throw new Error("applyReplace: no hay ítem fallido.");
    if (goals.length === 0) return "gave_up";
    if (sameNormalizedText(goals[0], failed.goal)) {
      if (!this.canRetryIdentical(failed)) return "identical_rewrite";
      this.replaceWith(failed, [failed.goal]);
      return "identical_retry";
    }
    this.replaceWith(failed, goals);
    return "accepted";
  }

  /**
   * Abandona el ítem fallido (`gave_up`) y los que dependen de él (`dependent[i]` corresponde a `laterItems[i]`; `null` = sin veredicto, que deja caer a todos: ante la
   * duda, un ítem que podría necesitar al abandonado no se ejecuta sin él). Los dependientes guardan el veredicto en `deps`.
   */
  giveUp(dependent: readonly boolean[] | null): void {
    const failed = this.failedItem;
    if (failed === undefined) throw new Error("giveUp: no hay ítem fallido.");
    const later = this.laterItems;
    const ops: Op[] = [{ op: "update", target: failed.id, value: { state: "dropped", dropReason: "gave_up" } }];
    later.forEach((item, i) => {
      if (dependent === null || dependent[i] !== false) {
        ops.push({ op: "update", target: item.id, value: { deps: [failed.id], state: "dropped", dropReason: "blocked_by_failed" } });
      }
    });
    this.ctx.apply(ops);
    this.resetFailure();
  }

  /** Reemplaza el ítem fallido por `goals` en su lugar; los de atrás se corren si hace falta. */
  private replaceWith(failed: PlanItem, goals: readonly string[]): void {
    const shift = goals.length - 1;
    const ops: Op[] = [{ op: "update", target: failed.id, value: { state: "replaced" } }];
    if (shift > 0) {
      for (const item of this.laterItems) ops.push({ op: "update", target: item.id, value: { order: item.order + shift } });
    }
    goals.forEach((goal, i) => {
      ops.push({ op: "add", target: "plan", value: { goal, origin: origin("rewrite", { of: failed.id }), order: failed.order + i } });
    });
    this.ctx.apply(ops);
    this.resetFailure();
  }

  private resetFailure(): void {
    this.failedCause = null;
    this.userAnswered = false;
  }

  /**
   * ¿El fallo da pie a repetir el ítem tal cual? Igual que en `TaskList`: `tool_failed` (el error de la herramienta es información nueva), `review_rejected` solo en el primer
   * fallo del ítem, o cualquier causa si el usuario respondió tras el fallo. Una vez por ítem, salvo con respuesta del usuario.
   */
  private canRetryIdentical(failed: PlanItem): boolean {
    const key = itemKey(failed.goal);
    if (key === "") return false;
    if (this.userAnswered) return true;
    const informative = this.failedCause === "tool_failed" || (this.failedCause === "review_rejected" && this.failStreak === 1);
    if (!informative || this.identicalRetried.has(key)) return false;
    this.identicalRetried.add(key);
    return true;
  }

  /** El plan quedó vacío tras cumplir el último ítem: hay que confirmar con el modelo que no falta nada. */
  askModelToConfirm(): void {
    this.asking = true;
  }
}
