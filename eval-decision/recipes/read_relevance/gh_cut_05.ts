/** read_relevance: umbral en 0.5 para equilibrar precisión y recall en lecturas. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("read_relevance"),
  name: "gh_cut_05",
  about: "Corte de relevant en 0,5.",
  zones: { relevant: { accept: 0.5, reject: 0.5 } },
};

export default recipe;
