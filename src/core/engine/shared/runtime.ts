/**
 * JARVIS Core — Estado de ejecución de una tarea que NO vive en el contexto.
 *
 * Las esperas del usuario (revisar la lista de pendientes, confirmar una mutación, responder una pregunta) son control de flujo del ejecutor: la espera
 * no está en el contexto, solo su resultado. Este objeto tiene el `AbortController` de la tarea, la espera actual
 * (aprobación o pregunta) y las operaciones con las que la fachada las resuelve. No emite eventos hacia la UI:
 * expone `onChange` opcional y la fachada de tareas lo conecta.
 *
 * Una sola espera a la vez: el ejecutor es secuencial. Cancelar resuelve cualquier espera como `cancelled`.
 */

import type {
  ApprovalOutcome,
  ApprovalRequest,
  ModelPause,
  PendingQuestion,
  ListReviewOutcome,
  ListReviewRequest,
  QuestionOutcome,
  Waiting,
} from "../../types/waiting.ts";
import { newId } from "../../utils.ts";

interface TaskRuntimeOptions {
  /** Se invoca cada vez que cambia la espera (`null` = ya no se espera nada). Un fallo del receptor no afecta al ejecutor. */
  readonly onChange?: (waiting: Waiting | null) => void;
  /** Se invoca cuando la tarea entra o sale de pausa por modelo no disponible. Un fallo del receptor no afecta al ejecutor. */
  readonly onPause?: (paused: ModelPause | null) => void;
}

interface PendingListEntry {
  readonly request: ListReviewRequest;
  readonly resolve: (outcome: ListReviewOutcome) => void;
}

interface PendingApprovalEntry {
  readonly request: ApprovalRequest;
  readonly resolve: (outcome: ApprovalOutcome) => void;
}

interface PendingQuestionEntry {
  readonly question: PendingQuestion;
  readonly resolve: (outcome: QuestionOutcome) => void;
}

export class TaskRuntime {
  private readonly controller = new AbortController();
  private readonly options: TaskRuntimeOptions;
  private listReview: PendingListEntry | null = null;
  private approval: PendingApprovalEntry | null = null;
  private question: PendingQuestionEntry | null = null;
  private _paused: ModelPause | null = null;
  /** «Aprobar siempre en esta tarea» y rechazos del usuario: solo en RAM y solo de esta tarea (claves de `policy/approvalKey.ts`). */
  private readonly alwaysApproved = new Set<string>();
  private readonly userRejected = new Set<string>();
  /** Buzón (doc de rediseño 05 §4): notas del usuario que llegaron con la tarea en curso y todavía no replantearon lo pendiente. */
  private readonly notes: string[] = [];
  /** Notas que llegaron antes del primer paso: un hecho necesita un paso, así que se escriben al abrirlo (`writeNoteFacts`). */
  private readonly unwritten: string[] = [];

  constructor(options: TaskRuntimeOptions = {}) {
    this.options = options;
  }

  /** Señal de cancelación de la tarea: se pasa a los modelos y compite contra `callTool`. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get cancelled(): boolean {
    return this.controller.signal.aborted;
  }

  /** Espera actual, o `null`. */
  get waiting(): Waiting | null {
    if (this.listReview) return { kind: "list", request: this.listReview.request };
    if (this.approval) return { kind: "approval", request: this.approval.request };
    if (this.question) return { kind: "question", question: this.question.question };
    return null;
  }

  /** Pausa actual por modelo no disponible, o `null`. */
  get paused(): ModelPause | null {
    return this._paused;
  }

  /** Marca o limpia la pausa por modelo no disponible. */
  setPaused(paused: ModelPause | null): void {
    if (this._paused === null && paused === null) return;
    if (this._paused !== null && paused !== null && this._paused.since === paused.since && this._paused.model === paused.model) return;
    this._paused = paused;
    this.notifyPause();
  }

  /** Cancela la tarea: aborta la señal y resuelve la espera activa como `cancelled`. Idempotente. */
  cancel(): void {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    const wasPaused = this._paused !== null;
    this._paused = null;
    const listReview = this.listReview;
    const approval = this.approval;
    const question = this.question;
    this.listReview = null;
    this.approval = null;
    this.question = null;
    listReview?.resolve({ kind: "cancelled" });
    approval?.resolve({ kind: "cancelled" });
    question?.resolve({ kind: "cancelled" });
    if (wasPaused) this.notifyPause();
    if (listReview || approval || question) this.notify();
  }

  // ─────────── Revisión de la lista de pendientes ───────────

  /** Espera la decisión del usuario sobre la lista propuesta. Con la tarea ya cancelada resuelve `cancelled` sin esperar. */
  requestListReview(input: Omit<ListReviewRequest, "id">): Promise<ListReviewOutcome> {
    if (this.cancelled) return Promise.resolve({ kind: "cancelled" });
    this.assertIdle();
    const request: ListReviewRequest = { ...input, id: newId("list") };
    return new Promise<ListReviewOutcome>((resolve) => {
      this.listReview = { request, resolve };
      this.notify();
    });
  }

  /**
   * Resuelve la revisión pendiente. Devuelve `false` si no hay una o su `id` no coincide. Aprobada, `items` es la lista que dejó el usuario (si la editó); rechazada,
   * `instruction` solo se conserva si no está vacía.
   */
  resolveListReview(id: string, decision: { readonly approved: true; readonly items?: readonly string[] } | { readonly approved: false; readonly instruction?: string }): boolean {
    const entry = this.listReview;
    if (!entry || entry.request.id !== id) return false;
    this.listReview = null;
    if (decision.approved) {
      entry.resolve(decision.items === undefined ? { kind: "approved" } : { kind: "approved", items: decision.items });
    } else {
      entry.resolve({ kind: "rejected", instruction: decision.instruction?.trim() ? decision.instruction.trim() : null });
    }
    this.notify();
    return true;
  }

  // ─────────── Confirmación de una mutación ───────────

  /** Espera la decisión del usuario sobre una mutación. Con la tarea ya cancelada resuelve `cancelled` sin esperar. */
  requestApproval(input: Omit<ApprovalRequest, "id">): Promise<ApprovalOutcome> {
    if (this.cancelled) return Promise.resolve({ kind: "cancelled" });
    this.assertIdle();
    const request: ApprovalRequest = { ...input, id: newId("approval") };
    return new Promise<ApprovalOutcome>((resolve) => {
      this.approval = { request, resolve };
      this.notify();
    });
  }

  /**
   * Resuelve la confirmación pendiente. Devuelve `false` si no hay una o su `id` no coincide (respuesta tardía o de otra
   * solicitud). `instruction` solo se conserva si se rechaza y no está vacía.
   */
  resolveApproval(id: string, approved: boolean, instruction?: string, remember = false): boolean {
    const entry = this.approval;
    if (!entry || entry.request.id !== id) return false;
    this.approval = null;
    const clean = instruction?.trim() ? instruction.trim() : null;
    // «Siempre» solo vale si la solicitud lo ofrecía (nunca para lo obligatorio de Guard).
    entry.resolve(approved ? (remember && entry.request.canRemember === true ? { kind: "approved", remember: true } : { kind: "approved" }) : { kind: "rejected", instruction: clean });
    this.notify();
    return true;
  }

  // ─────────── Aprobaciones recordadas en la tarea ───────────

  isAlwaysApproved(key: string): boolean {
    return this.alwaysApproved.has(key);
  }
  rememberApproval(key: string): void {
    this.alwaysApproved.add(key);
  }
  wasRejectedByUser(key: string): boolean {
    return this.userRejected.has(key);
  }
  rememberRejection(key: string): void {
    this.userRejected.add(key);
  }

  // ─────────── Pregunta al usuario (`ask_user`) ───────────

  /** Espera la respuesta del usuario a la pregunta de un paso. Con la tarea ya cancelada resuelve `cancelled`. */
  askUser(input: Omit<PendingQuestion, "id">): Promise<QuestionOutcome> {
    if (this.cancelled) return Promise.resolve({ kind: "cancelled" });
    this.assertIdle();
    const question: PendingQuestion = { ...input, id: newId("question") };
    return new Promise<QuestionOutcome>((resolve) => {
      this.question = { question, resolve };
      this.notify();
    });
  }

  /** Responde la pregunta abierta. Si se indica `id`, debe coincidir con la pregunta vigente. Una respuesta vacía se ignora: devuelve `false`. */
  answer(text: string, id?: string): boolean {
    const entry = this.question;
    const clean = text.trim();
    if (!entry || clean.length === 0) return false;
    if (id !== undefined && entry.question.id !== id) return false;
    this.question = null;
    entry.resolve({ kind: "answered", answer: clean });
    this.notify();
    return true;
  }

  // ─────────── Internos ───────────

  /** Una nota del usuario para la tarea en curso: se aplica en el próximo límite de ítem (`engine/task/mailbox.ts`). */
  pushNote(text: string, written = true): void {
    if (this.cancelled) return;
    this.notes.push(text);
    if (!written) this.unwritten.push(text);
  }

  /** Las notas que todavía no son hechos (llegaron sin paso abierto), y vacía la lista. */
  takeUnwrittenNotes(): string[] {
    return this.unwritten.splice(0, this.unwritten.length);
  }

  /** Las notas sin aplicar, en orden, y vacía el buzón. */
  takeNotes(): string[] {
    return this.notes.splice(0, this.notes.length);
  }

  get hasNotes(): boolean {
    return this.notes.length > 0;
  }

  private assertIdle(): void {
    if (this.listReview || this.approval || this.question) throw new Error("TaskRuntime: ya hay una espera activa (el ejecutor es secuencial).");
  }

  private notify(): void {
    try {
      this.options.onChange?.(this.waiting);
    } catch (error) {
      console.error("[TaskRuntime] onChange falló:", error);
    }
  }

  private notifyPause(): void {
    try {
      this.options.onPause?.(this._paused);
    } catch (error) {
      console.error("[TaskRuntime] onPause falló:", error);
    }
  }
}