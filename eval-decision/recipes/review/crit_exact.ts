/**
 * TIPO: texto (criterios).
 * D3 con criterios más exigentes para `approved` y `args_invalid`: el archivo correcto, el texto exacto (nunca vacío ni un marcador) y la acción pedida.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "review",
  name: "crit_exact",
  about: "Criterios: archivo, texto y acción exactos.",
  questions: (c) =>
    withCriteria(c, "review", {
      approved: "Every argument matches the Target: the right file, the exact text to write (never empty, never a placeholder) and the action asked.",
      args_invalid: "Some argument is wrong, empty, invented, reversed or contradicts the Target.",
    }),
};

export default recipe;
