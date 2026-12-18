/**
 * JARVIS Core — Hallazgos: verificar una lectura extrayendo (doc de rediseño 01 §5).
 *
 * Un ítem `gather` no se verifica preguntándole a Decisión 4 si la lectura «cumple» (la zona del medio, donde acierta como una moneda): el generativo extrae la
 * respuesta al ítem desde los datos de la lectura (`extractFinding`) y el código la ancla: cada número, ruta y nombre propio de la respuesta tiene que estar en los
 * datos. Sin respuesta, o con un valor que no está en los datos, la lectura se rechaza con `no_finding`; con respuesta anclada se aprueba y queda como hecho
 * `finding_<itemId>`, que ven los pasos siguientes, la lista de pendientes y la respuesta final (bloque `FINDINGS`).
 *
 * - Lecturas deterministas (`verify.okIsData`) también extraen: su resumen crudo no es la respuesta al ítem, y como hallazgo sus metadatos (tamaño, líneas, ruta) nunca llegaban
 *   al entregable y el cierre reabría en bucle (traza real 2026-12-13). Solo sin extractor el hallazgo es el resumen, sin su cabecera.
 * - Sin `extractFinding`, o si la extracción falla: no hay ruta de hallazgo y rige Decisión 4 como antes.
 */

import { findingKeyOf } from "../../ctx/index.ts";
import type { Call } from "../../ctx/index.ts";
import { BUDGET } from "../../budget.ts";
import { clip, errorMessage } from "../../utils.ts";
import type { EngineEnv } from "../shared/env.ts";
import { codeAnswersOk } from "./postcondition.ts";
import { normalizeText } from "./precheck/sources.ts";

/** Sin tildes, minúsculas y `/` como separador. */
const fold = (text: string): string => normalizeText(text.normalize("NFD").replace(/\p{M}+/gu, ""));
const digitsOf = (token: string): string => token.replace(/\D/g, "");

const NUMBER = /\d+(?:[.,:/-]\d+)*/g;
const PATH = /(?:[a-z]:[\\/]|https?:\/\/)[^\s"'<>|]+/gi;
/** Palabra con mayúscula inicial y al menos tres letras, que no abre una oración ni un ítem de lista (`- `, `• `, `1. `, comillas): la marca de un nombre propio. */
const NAME = /(?<![.!?:;\n\-•*("'«“]\s*|^\s*)(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]{2,}/gu;

/**
 * Los valores del hallazgo que no aparecen en los datos: números de dos o más cifras (comparados por sus dígitos: «1.234» y «1,234» son el mismo), rutas y
 * direcciones, y nombres propios (sin distinguir mayúsculas ni tildes). Vacío = anclado.
 */
export function unanchoredValues(finding: string, data: string, options: { readonly paths?: boolean } = {}): string[] {
  const missing: string[] = [];
  const dataDigits = new Set((data.match(NUMBER) ?? []).map(digitsOf));
  const dataAllDigits = digitsOf(data);
  // Sin rutas, tampoco cuentan los números ni los nombres que están dentro de una («Users», «Desktop», una carpeta «2026»): con un hallazgo que era la ruta del
  // archivo leído, el cierre pedía agregar «Users, Desktop» al entregable y el ítem de entrega lo corrompía (corrida real 2026-12-17, `total.txt`).
  const values = options.paths === false ? finding.replace(PATH, " ") : finding;
  for (const n of values.match(NUMBER) ?? []) {
    const d = digitsOf(n);
    if (d.length < 2) continue;
    if (!dataDigits.has(d) && !dataAllDigits.includes(d)) missing.push(n);
  }
  const folded = fold(data);
  for (const p of options.paths === false ? [] : (finding.match(PATH) ?? [])) {
    const clean = p.replace(/[.,;:)\]]+$/, "");
    if (!folded.includes(fold(clean))) missing.push(clean);
  }
  for (const name of values.match(NAME) ?? []) {
    if (!folded.includes(fold(name))) missing.push(name);
  }
  return [...new Set(missing)];
}

export type FindingCheck =
  /** El hallazgo, ya recortado al tope de un hecho, y el ítem al que responde. */
  | { readonly kind: "found"; readonly itemId: string; readonly finding: string }
  /** La lectura no trae la respuesta (o la respuesta no está anclada en los datos). */
  | { readonly kind: "none"; readonly unanchored: readonly string[] }
  /** No hay ruta de hallazgo para esta llamada: rige Decisión 4. */
  | { readonly kind: "not_applicable" };

/** El resumen sin su cabecera (`status: ok · file: … (71 B, …)`): metadatos de la herramienta, no datos del ítem. */
const withoutHeader = (summary: string): string => summary.replace(/^\s*status:[^\n]*\n?/i, "").trim() || summary.trim();

/** El ítem `gather` del que la llamada es una lectura con datos (por su paso), o `null`: solo esas se verifican extrayendo. */
function gatherItemOf(env: EngineEnv, call: Call): { readonly id: string; readonly goal: string } | null {
  if (call.kind !== "read" || call.status !== "ok" || call.summary === null || call.summary.trim() === "") return null;
  const itemId = env.ctx.find("steps", {}).find((s) => s.id === call.stepId)?.itemId ?? null;
  if (itemId === null) return null;
  const item = env.ctx.find("plan", {}).find((p) => p.id === itemId);
  return item?.kind === "gather" ? { id: item.id, goal: item.goal } : null;
}

/** El hallazgo de la lectura de un ítem `gather`, o `not_applicable`. No lanza: una extracción que falla deja la verificación a Decisión 4. */
export async function checkFinding(env: EngineEnv, call: Call): Promise<FindingCheck> {
  const item = gatherItemOf(env, call);
  const summary = call.summary ?? "";
  if (item === null) return { kind: "not_applicable" };
  const factMax = BUDGET.factValueMax;
  const extract = env.llm.extractFinding;
  // Sin extractor, una lectura determinista con contenido usa sus datos como hallazgo (sin la cabecera `status: …`); las demás, Decisión 4.
  if (extract === undefined) {
    return codeAnswersOk(call.tool, call.status, summary) ? { kind: "found", itemId: item.id, finding: clip(withoutHeader(summary), factMax) } : { kind: "not_applicable" };
  }
  const data = clip(summary, BUDGET.finding.dataChars);
  let finding: string | null;
  try {
    finding = (await extract({ item: item.goal, data }, env.runtime.signal)).finding;
  } catch (error) {
    if (!env.runtime.cancelled) console.warn(`[Engine] extracción del hallazgo no disponible (${errorMessage(error)}); verifica Decisión 4.`);
    return { kind: "not_applicable" };
  }
  if (finding === null) return { kind: "none", unanchored: [] };
  const unanchored = unanchoredValues(finding, data);
  if (unanchored.length > 0) {
    console.warn(`[Engine] hallazgo sin anclar en los datos (${unanchored.slice(0, 5).join(", ")}): se rechaza la lectura.`);
    return { kind: "none", unanchored };
  }
  return { kind: "found", itemId: item.id, finding: clip(finding, factMax) };
}

/** La op que guarda el hallazgo de un ítem (reemplaza uno anterior del mismo ítem). */
export const setFindingOp = (itemId: string, finding: string, stepId: string) =>
  ({ op: "set", target: `facts.${findingKeyOf(itemId)}`, value: { value: finding, stepId } }) as const;
