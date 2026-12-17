/** D2: aclara `find_files` vs `list_folder` (búsqueda recursiva/por patrón vs contenido directo). */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "tool",
  name: "gh_crit_find_vs_list",
  about: "Criterio: find_files para buscar por nombre/patrón; list_folder para ver una carpeta.",
  questions: (c) =>
    withCriteria(c, "selected_tool", {
      find_files: "Search for files matching a name or pattern (e.g. *.pdf) across folders or subfolders.",
      list_folder: "List the immediate entries inside a known folder path.",
    }),
};

export default recipe;
