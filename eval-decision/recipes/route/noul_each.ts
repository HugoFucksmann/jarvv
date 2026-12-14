/**
 * D1 con otro tipo de pregunta: una sí/no por ruta ofrecida («¿este paso corre acá?») en vez de un `choice`, y se elige la más probable. Cuesta lo mismo en
 * consultas (todas van juntas) y más en tokens.
 */
import { noul, noulQ, normalize } from "../../recipe.ts";
import type { Questions, Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "route",
  name: "noul_each",
  about: "Una sí/no por ruta y gana la más probable.",
  questions: (c) => {
    const q = c.captured.route;
    const criteria = q?.type === "choice" ? q.criteria : {};
    const out: Questions = {};
    for (const o of c.options) out[`r_${o}`] = noulQ(`Should the CURRENT step run on this route? Route: ${criteria[o] ?? o}`);
    return out;
  },
  combine: (a, c) => normalize(Object.fromEntries(c.options.map((o) => [o, noul(a, `r_${o}`)]))),
};

export default recipe;
