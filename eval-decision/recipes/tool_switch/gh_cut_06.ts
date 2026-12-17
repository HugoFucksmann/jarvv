/** R2: umbral más bajo (0.6) para `keep` cuando quedan herramientas viables en la ruta. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("tool_switch"),
  name: "gh_cut_06",
  about: "Corte de keep en 0,6.",
  zones: { keep: { accept: 0.6, reject: 0.6 } },
};

export default recipe;
