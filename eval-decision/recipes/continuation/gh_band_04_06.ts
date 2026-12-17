/** Continuation: banda de duda estrecha (0.4 - 0.6) para decidir más casos sin preguntar. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("continuation"),
  name: "gh_band_04_06",
  about: "Banda de duda 0,4-0,6 en follow.",
  zones: { follow: { accept: 0.6, reject: 0.4 } },
};

export default recipe;
