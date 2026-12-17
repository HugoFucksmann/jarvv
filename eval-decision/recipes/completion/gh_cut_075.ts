/** D5: umbral más estricto (0.75) para `complete` evitando cierres prematuros. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("completion"),
  name: "gh_cut_075",
  about: "Corte de complete en 0,75.",
  zones: { complete: { accept: 0.75, reject: 0.75 } },
};

export default recipe;
