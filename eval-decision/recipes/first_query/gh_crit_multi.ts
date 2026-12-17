/** D0: aclara el criterio de `multi` para distinguir pasos encadenados de una sola acción compuesta. */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "first_query",
  name: "gh_crit_multi",
  about: "Criterio de multi: requiere 2+ herramientas o leer/buscar antes de actuar.",
  questions: (c) =>
    withCriteria(c, "kind", {
      multi: "Requires two or more distinct steps or tools (e.g., search/read first, then write/move/open; or acting on multiple separate targets).",
    }),
};

export default recipe;
