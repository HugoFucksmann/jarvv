/**
 * JARVIS Core — Cierre de la tarea con el plan (doc de rediseño 01 §5.3 y §6). Reemplaza al libro de requisitos, que le preguntaba al modelo de decisión, por
 * requisito, si las lecturas traían el dato y cuánto había llegado al entregable. Con los hallazgos eso es una comprobación de texto, sin modelo:
 *
 *   un ítem `gather` hecho tiene su hallazgo (`finding_<itemId>`)
 *   un ítem `produce` hecho escribió un archivo que contiene los valores anclados de los hallazgos anteriores (números, rutas, nombres)
 *     → si falta alguno, un ítem de plantilla: agregar al archivo lo que se averiguó de ese ítem (hueco con nombre, reabre la lista)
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

/** El ítem que agrega a un entregable lo que se averiguó de un ítem `gather`. */
export const deliverItem = (goal: string, deliverable: string): string =>
  `Add to the file ${deliverable} the information found about: ${goal}. Keep the existing content and write only what is missing.`;

export interface PlanEvidence {
  /** Los ítems que cierran los huecos con nombre (vacío si no hay). */
  readonly gaps: readonly string[];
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
 * La evidencia del plan al vaciarse la cola. `extracting`: si la extracción de hallazgos está disponible (sin ella, un `gather` sin hallazgo no cuenta en contra:
 * se verificó como antes).
 */
export function planEvidence(ctx: TaskContext, disk: DiskView, extracting: boolean): PlanEvidence {
  const items = [...ctx.find("plan", {})].sort((a, b) => a.order - b.order);
  const findings = new Map(findingsOf(ctx.snapshot()).map((f) => [f.itemId, f]));
  const gaps: string[] = [];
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
      if (unanchoredValues(f.finding, text, { paths: false }).length > 0) gaps.push(deliverItem(f.goal, file));
    }
  }
  // Un hueco cuyo ítem de plantilla ya se intentó no se reabre de nuevo (lo mismo otra vez termina en `loop_blocked`): queda sin evidencia y decide Decisión 5.
  const tried = new Set(items.map((i) => i.goal));
  const retried = gaps.filter((g) => tried.has(g));
  const unique = [...new Set(gaps.filter((g) => !tried.has(g)))].slice(0, MAX_GAPS_PER_REOPEN);
  if (retried.length > 0) covered = false;
  return { gaps: unique, covered: covered && unique.length === 0 };
}
