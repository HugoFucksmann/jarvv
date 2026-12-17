/**
 * TIPO: tipo de pregunta (opciones → una sí/no).
 * R2 sin la pregunta de D2: solo «¿alguna de estas herramientas hace el paso?». Para comparar con `fit_gate`: si la pregunta nueva sola alcanza.
 */
import { noul, noulQ } from "../../recipe.ts";
import type { Case, Recipe } from "../../types.ts";

const toolsOf = (c: Case): string => {
  const q = c.captured.selected_tool;
  return q?.type === "choice" ? c.options.map((o) => `- ${o}: ${q.criteria[o] ?? o}`).join("\n") : "";
};

const recipe: Recipe = {
  point: "tool_switch",
  name: "fit_only",
  about: "keep = ¿alguna herramienta sirve? (sin la elección de D2).",
  questions: (c) => ({ fits: noulQ(`Can one of these tools do the step by itself?\n${toolsOf(c)}`) }),
  combine: (a) => ({ keep: noul(a, "fits") }),
};

export default recipe;
