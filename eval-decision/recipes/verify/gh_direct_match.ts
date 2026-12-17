/** D4: exige umbral 0.7 en `ok` y `cumple` para evitar aprobar llamadas ambiguas. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("verify"),
  name: "gh_direct_match",
  about: "Corte 0,7 en ok y cumple.",
  zones: { ok: { accept: 0.7, reject: 0.7 }, cumple: { accept: 0.7, reject: 0.7 } },
};

export default recipe;
