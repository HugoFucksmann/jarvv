/**
 * TIPO: tipo de pregunta (opciones → una sí/no por opción).
 * D2 con una pregunta sí/no por herramienta ofrecida; gana la más probable (normalizado). Misma idea que `route/noul_each`.
 */
import { normalize, noul, noulQ } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "noul_each",
  about: "Una sí/no por herramienta y gana la más probable.",
  questions: (c) => {
    const q = c.captured.selected_tool;
    const criteria = q?.type === "choice" ? q.criteria : {};
    const out: Questions = {};
    for (const o of c.options) out[`t_${o}`] = noulQ(`Does this tool directly do the step? Tool ${o}: ${criteria[o] ?? o}`);
    return out;
  },
  combine: (a, c) => normalize(Object.fromEntries(c.options.map((o) => [o, noul(a, `t_${o}`)]))),
};

export default recipe;
