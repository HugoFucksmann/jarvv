/** D4: ajusta la instrucción de `cumple` para detectar respuestas vacías, 0 resultados o datos ajenos. */
import { withInstructions } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "verify",
  name: "gh_crit_usable",
  about: "Instrucción de cumple: rechazar ok técnico con 0 resultados, vacío o dato ajeno.",
  questions: (c) =>
    withInstructions(
      c,
      "cumple",
      "Did the call return usable data that actually answers the step (not empty, not 0 matches, and not unrelated to what was asked)?",
    ),
};

export default recipe;
