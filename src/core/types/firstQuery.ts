/**
 * JARVIS Core — Primera consulta de decisión de una tarea: ¿charla, una acción o varias? (vive en `types/` para que los modelos y los contratos no importen del motor)
 *
 * Funciones puras con los umbrales de la consulta. Una sola consulta de decisión con dos preguntas sobre la
 * solicitud (`kind`, `choice`: chat / single / multi, de la que solo se usa la probabilidad de `chat`; y `multi`, `noul`). Medido con un conjunto chico;
 * el dataset del laboratorio (`eval/datasets/D0/`) es la medida que manda.
 */

import { THRESHOLDS } from "../thresholds.ts";

const FIRST_QUERY_KINDS = ["chat", "single", "multi"] as const;
export type FirstQueryKind = (typeof FIRST_QUERY_KINDS)[number];

/** Charla, una acción o varias, a partir de la probabilidad de `chat` y la de `multi`. Sin probabilidad de `chat` nunca es charla. */
export function firstQueryKind(chatProbability: number | undefined, multiProbability: number | undefined): FirstQueryKind {
  if (typeof chatProbability === "number" && chatProbability >= THRESHOLDS.firstQuery.chat) return "chat";
  if (typeof multiProbability === "number" && multiProbability >= THRESHOLDS.firstQuery.multi) return "multi";
  return "single";
}
