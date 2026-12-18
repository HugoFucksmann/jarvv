/**
 * JARVIS Core — Cierre de la tarea con el plan (doc de rediseño 01 §5.3 y §6). Reemplaza al libro de requisitos, que le preguntaba al modelo de decisión, por
 * requisito, si las lecturas traían el dato y cuánto había llegado al entregable. Con los hallazgos eso es una comprobación de texto, sin modelo:
 *
 *   un ítem `gather` hecho tiene su hallazgo (`finding_<itemId>`)
 *   un ítem `produce` hecho escribió un archivo que contiene los valores anclados de los hallazgos anteriores (números, rutas, nombres)
 *     → si falta la mitad o más, una sospecha (`planCheck`): el texto solo ve valores copiados, así que la decide el modelo de decisión (`deliverable_use`, en
 *       `completion.ts`): ¿el archivo igual contiene lo averiguado, o un resultado hecho con eso (un total, una traducción)? Si no, o sin esa consulta, un ítem de
 *       plantilla: agregar al archivo lo que se averiguó de ese ítem (hueco con nombre, reabre la lista)
 *
 * `covered`: toda la evidencia está; con la lista cubriendo la solicitud (`list_coverage`) la tarea cierra sin Decisión 5. Si algo no se puede comprobar (un archivo
 * que no se puede leer, un `gather` sin hallazgo porque la extracción no estuvo disponible), no hay hueco pero tampoco evidencia: decide Decisión 5.
 */

import type { PlanItem, TaskContext } from "../../ctx/index.ts";
import { findingsOf } from "../../ctx/index.ts";
import type { DiskView } from "../../types/disk.ts";
import { placedPathArg, toolComposesFromReads } from "../../tools/manifest.ts";
import { unanchoredValues } from "../call/finding.ts";

/** Huecos que se convierten en ítems por reapertura. */
const MAX_GAPS_PER_REOPEN = 3;
/** Lo que se lee de un entregable para buscar los hallazgos. */
const DELIVERABLE_READ_BYTES = 256 * 1024;

/**
 * El ítem que agrega a un entregable lo que se averiguó de un ítem `gather`: nombra el hallazgo y los valores que faltan en el archivo, para que el modelo escriba eso y no
 * complete de memoria (la escritura se comprueba además por código: `engine/call/deliver.ts`).
 */
export const deliverItem = (goal: string, deliverable: string, finding: string, missing: readonly string[]): string =>
  `Add to the file ${deliverable} what was found about "${goal}": ${finding.replace(/\s+/g, " ").trim()} — the file is missing: ${missing.join(", ")}. Keep the existing content and add only that.`;

/** Un hallazgo cuyos valores faltan en buena parte del entregable (comprobación de texto): hueco, salvo que el modelo de decisión diga que el archivo lo usa. */
export interface DeliverableSuspect {
  readonly goal: string;
  readonly finding: string;
  /** La ruta del entregable. */
  readonly file: string;
  /** Lo leído del entregable. */
  readonly text: string;
  /** Los valores del hallazgo que el texto no encontró. */
  readonly missing: readonly string[];
}

/** Lo que la comprobación de texto sabe del plan: las sospechas y si el resto de la evidencia está. */
export interface PlanCheck {
  readonly suspects: readonly DeliverableSuspect[];
  /** ¿Toda la evidencia que no son sospechas está y se pudo comprobar? */
  readonly covered: boolean;
}

export interface PlanEvidence {
  /** Los ítems que cierran los huecos con nombre (vacío si no hay). */
  readonly gaps: readonly string[];
  /**
   * Con huecos: los ítems ya hechos que solo leyeron un entregable con hueco («corroborar que el archivo tiene todo»). Corrieron antes de que se completara y su
   * resultado quedó viejo: se repiten después de los ítems de entrega (traza real del viaje a Mendoza, 2026-12-14).
   */
  readonly rechecks: readonly string[];
  /** ¿Toda la evidencia del plan está y se pudo comprobar? */
  readonly covered: boolean;
}

/** El archivo que escribió el último paso de un ítem `produce` (la escritura aprobada que compone lo leído), o `null`. */
function deliverableOf(ctx: TaskContext, item: PlanItem): string | null {
  const step = ctx.find("steps", {}).filter((s) => s.itemId === item.id).at(-1);
  if (step === undefined) return null;
  const write = ctx
    .find("calls", { stepId: step.id })
    .filter((c) => c.kind === "write" && c.verdict === "approved" && toolComposesFromReads(c.tool))
    .at(-1);
  const path = write?.args?.[placedPathArg(write.tool)];
  return typeof path === "string" && path !== "" ? path : null;
}

/**
 * La comprobación de texto del plan al vaciarse la cola. `extracting`: si la extracción de hallazgos está disponible (sin ella, un `gather` sin hallazgo no cuenta en contra:
 * se verificó como antes).
 */
export function planCheck(ctx: TaskContext, disk: DiskView, extracting: boolean): PlanCheck {
  const items = [...ctx.find("plan", {})].sort((a, b) => a.order - b.order);
  const findings = new Map(findingsOf(ctx.snapshot()).map((f) => [f.itemId, f]));
  const suspects: DeliverableSuspect[] = [];
  let covered = true;

  for (const item of items) {
    if (item.state !== "done") continue;
    if (item.kind === "gather" && !findings.has(item.id) && extracting) covered = false;
    if (item.kind !== "produce") continue;
    const file = deliverableOf(ctx, item);
    let text: string | null = null;
    try {
      text = file === null ? null : (disk.readText?.(file, DELIVERABLE_READ_BYTES) ?? null);
    } catch {
      text = null;
    }
    if (file === null || text === null) {
      covered = false;
      continue;
    }
    // Los hallazgos de los ítems anteriores (la cadena lineal: `deps` nulo depende de lo de antes).
    for (const before of items) {
      if (before.order >= item.order) break;
      const f = findings.get(before.id);
      if (f === undefined) continue;
      // Números y nombres: una ruta del hallazgo (de dónde salió el dato) no tiene por qué estar en el entregable.
      // Hueco = el entregable ignoró el hallazgo (falta la mitad o más de sus valores), no que le falte uno: el archivo es un resumen, y un hallazgo completo trae
      // también ruido de la página («compará 1.927 hoteles»). Exigirlo todo abría ítems de entrega que fallaban en bucle (traza real, 2026-12-14).
      const missing = unanchoredValues(f.finding, text, { paths: false });
      const values = unanchoredValues(f.finding, "", { paths: false });
      if (missing.length > 0 && missing.length * 2 >= values.length) suspects.push({ goal: f.goal, finding: f.finding, file, text, missing });
    }
  }
  return { suspects, covered };
}

/** La evidencia del plan: las sospechas que quedaron (`kept`, las que el modelo de decisión no aceptó o todas sin él) son huecos. */
export function planEvidence(ctx: TaskContext, check: PlanCheck, kept: readonly DeliverableSuspect[]): PlanEvidence {
  const items = [...ctx.find("plan", {})].sort((a, b) => a.order - b.order);
  let covered = check.covered;
  const gaps = kept.map((s) => deliverItem(s.goal, s.file, s.finding, s.missing));
  const gapFiles = new Set(kept.map((s) => s.file));
  // Un hueco cuyo ítem de plantilla ya se intentó no se reabre de nuevo (lo mismo otra vez termina en `loop_blocked`): queda sin evidencia y decide Decisión 5.
  const tried = new Set(items.map((i) => i.goal));
  const retried = gaps.filter((g) => tried.has(g));
  const unique = [...new Set(gaps.filter((g) => !tried.has(g)))].slice(0, MAX_GAPS_PER_REOPEN);
  if (retried.length > 0) covered = false;
  const rechecks = unique.length === 0 ? [] : items.filter((i) => i.state === "done" && readsOnly(ctx, i.id, gapFiles)).map((i) => i.goal);
  return { gaps: unique, rechecks, covered: covered && unique.length === 0 };
}

/** ¿Todas las llamadas ejecutadas del ítem fueron lecturas, y alguna leyó uno de `files`? */
function readsOnly(ctx: TaskContext, itemId: string, files: ReadonlySet<string>): boolean {
  const steps = new Set(ctx.find("steps", {}).filter((s) => s.itemId === itemId).map((s) => s.id));
  const calls = ctx.find("calls", {}).filter((c) => steps.has(c.stepId) && c.verdict === "approved");
  if (calls.length === 0 || calls.some((c) => c.kind !== "read")) return false;
  const lower = new Set([...files].map((f) => f.toLowerCase()));
  return calls.some((c) => typeof c.args?.path === "string" && lower.has(c.args.path.toLowerCase()));
}
