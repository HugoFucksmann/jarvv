/** dependency: umbral en 0.5 para `dependent`. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("dependency"),
  name: "gh_cut_05",
  about: "Corte de dependent en 0,5.",
  zones: { dependent: { accept: 0.5, reject: 0.5 } },
};

export default recipe;
