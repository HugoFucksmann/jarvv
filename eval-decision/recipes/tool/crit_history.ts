/**
 * TIPO: texto (criterios de una opción).
 * D2 con otro texto para `recall_history` (si se ofrece): las preguntas sobre lo que hizo el usuario van al historial, no a listar carpetas.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "crit_history",
  about: "Criterio de recall_history: qué hizo el usuario y cuándo.",
  questions: (c) =>
    withCriteria(c, "selected_tool", {
      recall_history: "What the user or the assistant did before: past tasks, actions on files or folders, when. Use it for questions like \"what did I do today with…\".",
    }),
};

export default recipe;
