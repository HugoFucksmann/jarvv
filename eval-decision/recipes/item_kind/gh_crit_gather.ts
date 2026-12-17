/** item_kind: aclara el criterio de `gather` (leer, buscar, listar, consultar sistema o historial). */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "item_kind",
  name: "gh_crit_gather",
  about: "Criterio de gather: solo obtiene información sin modificar archivos ni abrir UI.",
  questions: (c) =>
    withCriteria(c, "kind", {
      gather: "Only obtains or checks information (read_file, list_folder, find_files, recall_history, web_search, system_info) without modifying files or opening on screen.",
    }),
};

export default recipe;
