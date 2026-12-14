/**
 * JARVIS Core — Escrituras de un ítem de entrega (doc de rediseño 01 §6): cuando el cierre por plan ve que un archivo no tiene lo que se averiguó, reabre con un ítem de
 * plantilla («agregá al archivo lo que se encontró sobre…»). Ese ítem solo puede escribir lo averiguado: en una traza real (viaje a Mendoza, 2026-12-14) no faltaba nada y
 * el modelo completó con lugares que sabía de memoria, que quedaron en el archivo del usuario como si fueran hallazgos.
 *
 * Por código, antes de autorizar: lo que la llamada agrega (`content`, `newText`, `text`) no puede traer números ni nombres propios que no estén en los hallazgos de la tarea,
 * en el ítem o en el archivo tal como está. Si los trae, la llamada se rechaza con una razón que llega al LLM de argumentos.
 */

import { findingsOf } from "../../ctx/index.ts";
import type { TaskContext } from "../../ctx/index.ts";
import type { DiskView } from "../../types/disk.ts";
import { unanchoredValues } from "./finding.ts";

/** La regla de origen de los ítems de entrega (`plan.reopenWith`). */
export const DELIVER_RULE = "deliver_finding";

/** Los argumentos que traen el texto que se escribe. */
const WRITTEN_KEYS = ["content", "newText", "text"] as const;
const FILE_READ_BYTES = 256 * 1024;

/** El ítem de entrega del paso, o `null` si el paso es de otro ítem. */
function deliverItemOf(ctx: TaskContext, stepId: string): { readonly goal: string } | null {
  const itemId = ctx.find("steps", {}).find((s) => s.id === stepId)?.itemId ?? null;
  const item = itemId === null ? undefined : ctx.find("plan", {}).find((p) => p.id === itemId);
  return item !== undefined && item.origin.by === "template" && item.origin.rule === DELIVER_RULE ? { goal: item.goal } : null;
}

/** Razón de rechazo (en inglés, va al LLM de argumentos) si la escritura de un ítem de entrega agrega valores que la tarea no averiguó; si no, `null`. */
export function deliverWriteProblem(ctx: TaskContext, stepId: string, args: Readonly<Record<string, unknown>>, disk: DiskView): string | null {
  const item = deliverItemOf(ctx, stepId);
  if (item === null) return null;
  const written = WRITTEN_KEYS.map((k) => args[k]).filter((v): v is string => typeof v === "string").join("\n");
  if (written.trim() === "") return null;
  let current = "";
  const path = typeof args.path === "string" ? args.path : null;
  try {
    current = path === null ? "" : (disk.readText?.(path, FILE_READ_BYTES) ?? "");
  } catch {
    current = "";
  }
  const known = [item.goal, current, ...findingsOf(ctx.snapshot()).map((f) => f.finding)].join("\n");
  const invented = unanchoredValues(written, known, { paths: false });
  if (invented.length === 0) return null;
  return `These values are not in what the task found: ${invented.slice(0, 8).join(", ")}. Write only the information the step lists, copied from the findings; add nothing from memory.`;
}
