/**
 * TIPO: texto (criterios de una opción).
 * crit_history recortado a los 80 caracteres que admite el catálogo de ROOT (MAX_TOOL_DESC_CHARS), versión a.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "crit_history_80a",
  about: "crit_history en 80 caracteres (a).",
  questions: (c) => withCriteria(c, "selected_tool", { recall_history: "What was done before: past tasks, actions on files or folders, and when." }),
};

export default recipe;
