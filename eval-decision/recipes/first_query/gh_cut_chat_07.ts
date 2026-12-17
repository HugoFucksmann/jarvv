/** D0: umbral más estricto para `chat` (0.7) para evitar que pedidos de acción caigan como charla. */
import { prodRecipe } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  ...prodRecipe("first_query"),
  name: "gh_cut_chat_07",
  about: "Corte de chat en 0,7.",
  zones: { chat: { accept: 0.7, reject: 0.7 } },
};

export default recipe;
