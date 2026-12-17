/**
 * TIPO: más preguntas (mínimo: una pregunta nueva que puede vetar).
 * R2 con una pregunta sí/no nueva: ¿alguna de las herramientas que quedan hace el paso? `keep` es el mínimo entre esa y la probabilidad de la elegida: si ninguna sirve, cambia de ruta aunque D2 esté «seguro» (la probabilidad de D2 se reparte solo entre las que quedan).
 */
import { combine, noul, noulQ, probs } from "../../recipe.ts";
import type { Case, Questions, Recipe } from "../../types.ts";

const toolsOf = (c: Case): string => {
  const q = c.captured.selected_tool;
  return q?.type === "choice" ? c.options.map((o) => `- ${o}: ${q.criteria[o] ?? o}`).join("\n") : "";
};

const recipe: Recipe = {
  point: "tool_switch",
  name: "fit_gate",
  about: "keep = mín(probabilidad de la elegida, ¿alguna herramienta sirve?).",
  questions: (c) => ({
    ...(structuredClone(c.captured) as Questions),
    fits: noulQ(`Can one of these tools do the step by itself?\n${toolsOf(c)}`, {
      true: "One of the tools does exactly what the step asks.",
      false: "None of them does it: the step needs another kind of tool (a command, a calculation, the history...).",
    }),
  }),
  combine: (a, c) => {
    const p = probs(a, "selected_tool");
    return { keep: combine.min([Math.max(...c.options.map((o) => p[o] ?? 0)), noul(a, "fits")]) };
  },
};

export default recipe;
