/**
 * TIPO: texto (criterios de una opción).
 * crit_history recortado a los 80 caracteres que admite el catálogo de ROOT (MAX_TOOL_DESC_CHARS), versión b.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "crit_history_80b",
  about: "crit_history en 80 caracteres (b).",
  questions: (c) => withCriteria(c, "selected_tool", { recall_history: "Past tasks and file actions done before, and when (\"what did I do today…\")." }),
};

export default recipe;
