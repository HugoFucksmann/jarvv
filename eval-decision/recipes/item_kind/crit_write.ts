/**
 * TIPO: texto (criterios).
 * Tipo de ítem con el criterio de `act` ampliado: «Add to the file … what was found about …» es escribir, aunque traiga datos encontrados.
 */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "item_kind",
  name: "crit_write",
  about: "act incluye agregar a un archivo lo encontrado.",
  questions: (c) =>
    withCriteria(c, "kind", {
      act: "An action on the computer: creating, writing or adding to a file or folder (also \"Add to the file … what was found about …\", even with the data in it), moving, opening, playing or running something.",
    }),
};

export default recipe;
