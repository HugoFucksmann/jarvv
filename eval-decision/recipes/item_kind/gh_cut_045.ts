/** item_kind: umbral más bajo (0.45) para `gather` cuando el ítem mezcla lectura y destino. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("item_kind"),
  name: "gh_cut_045",
  about: "Corte de gather en 0,45.",
  zones: { gather: { accept: 0.45, reject: 0.45 } },
};

export default recipe;
