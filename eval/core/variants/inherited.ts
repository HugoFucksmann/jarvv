/**
 * eval/core/variants/inherited.ts
 *
 * Detecta las opciones que una variante `mode: "prompt"` no escribió y heredó de producción. Una variante arma sus preguntas llamando
 * a `DECISION_PROMPTS.<builder>` y pisando textos; lo que no pisa queda con el de `src`, y compararlo por igualdad no sirve (una
 * variante puede escribir, a propósito, el mismo texto que producción). Por eso se arma el request con los textos de producción
 * marcados: una opción que conserva la marca no la escribió la variante.
 */

import { COMPAT_DECISION_PROMPTS, DECISION_PROMPTS } from "../contract.ts";
import type { DecisionRequest } from "../types.ts";

const MARK = "⁣PROD⁣";

interface DecisionInputShape {
  questions: Record<string, { criteria?: Record<string, string> | readonly string[] }>;
}

type Builder = (data: unknown) => unknown;

/** Los criterios de cada pregunta con la marca de producción (idempotente). */
function tagInput(input: DecisionInputShape): DecisionInputShape {
  for (const q of Object.values(input.questions)) {
    if (q.criteria === undefined) continue;
    if (Array.isArray(q.criteria)) {
      q.criteria = q.criteria.map((text) => (text.startsWith(MARK) ? text : MARK + text));
    } else {
      const crit = q.criteria as Record<string, string>;
      q.criteria = Object.fromEntries(Object.entries(crit).map(([k, text]) => [k, text.startsWith(MARK) ? text : MARK + text]));
    }
  }
  return input;
}

function tag(result: unknown): unknown {
  if (result && typeof result === "object" && "questions" in result && (result as { questions?: unknown }).questions != null) {
    return tagInput(result as DecisionInputShape);
  }
  if (result && typeof result === "object") {
    const out: Record<string, unknown> = { ...(result as Record<string, unknown>) };
    for (const [k, v] of Object.entries(out)) {
      if (v && typeof v === "object" && "questions" in v && (v as { questions?: unknown }).questions != null) {
        out[k] = tagInput(v as DecisionInputShape);
      }
    }
    return out;
  }
  return result;
}

/** Ejecuta `fn` (síncrona) con todos los builders de `DECISION_PROMPTS` devolviendo los textos de criterios marcados. Restaura siempre. */
export function withTaggedProd<T>(fn: () => T): T {
  const prodTable = DECISION_PROMPTS as unknown as Record<string, Builder>;
  const compatTable = COMPAT_DECISION_PROMPTS as unknown as Record<string, Builder>;
  const origProd = { ...prodTable };
  const origCompat = { ...compatTable };
  for (const [name, build] of Object.entries(origProd)) {
    if (typeof build === "function") prodTable[name] = (data) => tag(build.call(DECISION_PROMPTS, data));
  }
  for (const [name, build] of Object.entries(origCompat)) {
    if (typeof build === "function") compatTable[name] = (data) => tag(build.call(COMPAT_DECISION_PROMPTS, data));
  }
  try {
    return fn();
  } finally {
    Object.assign(prodTable, origProd);
    Object.assign(compatTable, origCompat);
  }
}

/** `pregunta.opción` de las opciones que conservan la marca de producción. */
export function inheritedOptions(request: DecisionRequest): string[] {
  const out: string[] = [];
  for (const [key, q] of Object.entries(request.questions)) {
    if (!q.criteria) continue;
    const entries = Array.isArray(q.criteria)
      ? q.criteria.map((text, i) => [String(i), text] as const)
      : Object.entries(q.criteria);
    for (const [option, text] of entries) {
      if (text.includes(MARK)) out.push(`${key}.${option}`);
    }
  }
  return out;
}
