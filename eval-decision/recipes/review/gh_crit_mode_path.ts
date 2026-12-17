/** D3: aclara `args_invalid` para detectar modos incompatibles (`create_only` vs `append`/`overwrite`) y rutas vacías. */
import { withCriteria } from "../../recipe.ts";
import type { Recipe } from "../../types.ts";

const recipe: Recipe = {
  point: "review",
  name: "gh_crit_mode_path",
  about: "Criterio de args_invalid: modo incompatible con el pedido o rutas vacías/iguales.",
  questions: (c) =>
    withCriteria(c, "review", {
      args_invalid: "Any argument is empty, malformed, has source == destination, or uses a write mode (create_only/append/overwrite) that contradicts the step.",
    }),
};

export default recipe;
