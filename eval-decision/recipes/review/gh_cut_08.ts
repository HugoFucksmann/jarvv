/** D3: umbral de aprobación más exigente (0.8) para reducir falsos positivos en escrituras. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("review"),
  name: "gh_cut_08",
  about: "Corte de approved en 0,8.",
  zones: { approved: { accept: 0.8, reject: 0.8 } },
};

export default recipe;
