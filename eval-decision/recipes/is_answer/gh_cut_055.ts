/** is_answer: umbral en 0.55 para `answer` sin banda de duda. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("is_answer"),
  name: "gh_cut_055",
  about: "Corte de answer en 0,55.",
  zones: { answer: { accept: 0.55, reject: 0.55 } },
};

export default recipe;
