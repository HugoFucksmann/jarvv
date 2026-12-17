/**
 * TIPO: tipo de pregunta (sí/no → escala).
 * D5 con una escala de cinco niveles (nada, menos de la mitad, la mitad, falta una parte, todo) en vez de un sí/no; la señal es el valor esperado entre 0 y 1.
 */
import { probs } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "completion",
  name: "score_parts",
  about: "Escala 0–4 de cuánto del pedido está hecho → valor esperado.",
  questions: () => ({
    done: {
      type: "score",
      instructions: "Using only what DONE shows, how much of the REQUEST is already done?",
      criteria: ["Nothing", "Less than half", "About half", "All but one part", "Every part"],
    },
  }),
  combine: (a) => {
    const p = probs(a, "done");
    const levels = ["Nothing", "Less than half", "About half", "All but one part", "Every part"];
    const at = (i: number) => p[String(i)] ?? p[levels[i]] ?? 0;
    const total = levels.reduce((t, _, i) => t + at(i), 0);
    return { request_complete: total > 0 ? levels.reduce((t, _, i) => t + at(i) * (i / 4), 0) / total : Number.NaN };
  },
};

export default recipe;
